import os
import secrets
import uuid
from datetime import timedelta
from pathlib import Path
from django.contrib.auth import get_user_model
from django.http import FileResponse
from django.utils import timezone
from django.db import connection, transaction
from django.db.models import Q
from rest_framework import generics, permissions, status
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView
from .models import Subject, SubjectTeachingAssignment, SubjectEnrolment, LiveLesson, LiveMeeting, LessonAttendance, WaitingRoomEntry, ClassroomMessage, ClassroomHandRaise, LibraryBook, LessonBookShare, ClassroomFeedback
from .serializers import SubjectSerializer, LiveLessonSerializer, LibraryBookSerializer
from .services import create_or_get_meeting, issue_livekit_token, issue_livekit_guest_token, remove_livekit_participant, set_livekit_participant_publish_permission, end_livekit_room, mute_livekit_participant_tracks, send_livekit_data, stop_livekit_recording
from apps.payments.services import user_has_subscription_access


_lesson_topic_schema_ready = False


def _ensure_lesson_topic_schema():
    """Repair legacy production databases before lesson serializers query new fields."""
    global _lesson_topic_schema_ready
    if _lesson_topic_schema_ready:
        return
    table = LiveLesson._meta.db_table
    quote = connection.ops.quote_name
    if connection.vendor == "postgresql":
        with connection.cursor() as cursor:
            for field_name in ("topic", "subtopic"):
                field = LiveLesson._meta.get_field(field_name)
                cursor.execute(
                    f"ALTER TABLE IF EXISTS {quote(table)} "
                    f"ADD COLUMN IF NOT EXISTS {quote(field.column)} "
                    f"{field.db_type(connection)} NOT NULL DEFAULT ''"
                )
                cursor.execute(
                    f"ALTER TABLE IF EXISTS {quote(table)} "
                    f"ALTER COLUMN {quote(field.column)} DROP DEFAULT"
                )
    else:
        with connection.cursor() as cursor:
            tables = set(connection.introspection.table_names(cursor))
            if table in tables:
                columns = {
                    column.name
                    for column in connection.introspection.get_table_description(cursor, table)
                }
                for field_name in ("topic", "subtopic"):
                    field = LiveLesson._meta.get_field(field_name)
                    if field.column not in columns:
                        with connection.schema_editor() as editor:
                            editor.add_field(LiveLesson, field)
                        columns.add(field.column)
    _lesson_topic_schema_ready = True


def _is_teacher_role(user):
    """Accept the canonical lecturer role and legacy teacher alias."""
    return str(getattr(user, "role", "")).strip().lower() in {"lecturer", "teacher"}


def _has_teacher_privileges(user):
    """Every approved teacher has host controls in every classroom."""
    return _is_teacher_role(user) or bool(user.is_staff) or str(getattr(user, "role", "")).strip().lower() == "admin"


def _complete_expired_lessons():
    """Close scheduled lessons at their exact configured end time."""
    _ensure_lesson_topic_schema()
    now = timezone.now()
    expired_ids = []
    for lesson in LiveLesson.objects.filter(status=LiveLesson.Status.SCHEDULED).only("id", "starts_at", "duration_minutes").iterator():
        if lesson.ends_at <= now:
            expired_ids.append(lesson.id)
            meeting = LiveMeeting.objects.filter(lesson_id=lesson.id, status=LiveMeeting.Status.CREATED).first()
            try:
                stop_livekit_recording(lesson)
            except Exception:
                import logging
                logging.getLogger(__name__).exception("Could not stop expired lesson recording %s", lesson.id)
            if meeting:
                try:
                    end_livekit_room(meeting.room_name)
                except Exception:
                    import logging
                    logging.getLogger(__name__).exception("Could not close expired lesson room %s", lesson.id)
    if expired_ids:
        LiveLesson.objects.filter(id__in=expired_ids, status=LiveLesson.Status.SCHEDULED).update(status=LiveLesson.Status.COMPLETED)
        LiveMeeting.objects.filter(lesson_id__in=expired_ids, status=LiveMeeting.Status.CREATED).update(
            status=LiveMeeting.Status.ENDED, ended_at=now
        )

class SubjectListView(generics.ListAPIView):
    serializer_class = SubjectSerializer
    permission_classes = [permissions.AllowAny]
    queryset = Subject.objects.filter(is_active=True).select_related("teaching_assignment__lecturer")

class PublicLessonListView(generics.ListAPIView):
    serializer_class = LiveLessonSerializer
    permission_classes = [permissions.AllowAny]
    def get_queryset(self):
        _complete_expired_lessons()
        return LiveLesson.objects.filter(is_public=True, is_free=True, status=LiveLesson.Status.SCHEDULED).filter(Q(is_general_meeting=True) | Q(starts_at__date=timezone.localdate())).select_related("subject", "teacher")

class PublicLessonJoinView(APIView):
    permission_classes = [permissions.AllowAny]
    def _lesson(self, lesson_id):
        _complete_expired_lessons()
        return LiveLesson.objects.select_related("subject", "teacher").filter(id=lesson_id, is_public=True, is_free=True, status=LiveLesson.Status.SCHEDULED).first()
    def _connection(self, lesson, identity, name, host=False):
        now = timezone.now()
        # Public free sessions may be opened early by the host on the scheduled Kampala date.
        # This lets the host start the room before the advertised start time without changing the timetable.
        same_local_day = timezone.localdate(now) == timezone.localdate(lesson.starts_at)
        if now >= lesson.ends_at:
            raise PermissionDenied("This lesson has ended. Its classroom link is no longer available.")
        if not lesson.is_general_meeting and now < lesson.starts_at - timedelta(minutes=15) and not same_local_day:
            raise PermissionDenied("This free lesson is not within its joining window.")
        meeting = create_or_get_meeting(lesson)
        from livekit import api
        import os
        server_url, key, secret = os.getenv("LIVEKIT_URL"), os.getenv("LIVEKIT_API_KEY"), os.getenv("LIVEKIT_API_SECRET")
        if not all((server_url, key, secret)):
            raise RuntimeError("LiveKit is not configured.")
        grants = api.VideoGrants(room_join=True, room=meeting.room_name, can_publish=True, can_subscribe=True, can_publish_data=True, room_admin=host)
        token = api.AccessToken(key, secret).with_identity(identity).with_name(name).with_grants(grants).to_jwt()
        return {"provider":"livekit","server_url":server_url,"room_name":meeting.room_name,"token":token,"role":"host" if host else "student","lesson":LiveLessonSerializer(lesson).data}
    def post(self, request, lesson_id):
        lesson = self._lesson(lesson_id)
        if not lesson:
            return Response({"detail":"Free lesson not found."}, status=status.HTTP_404_NOT_FOUND)
        # Normal guest entry is direct. The teacher can move a disruptive
        # participant into the waiting room later using the moderation action.
        name = str(request.data.get("name", "")).strip()[:120] or "Guest"
        identity = "guest-" + uuid.uuid4().hex[:20]
        try:
            connection = self._connection(lesson, identity, name, host=False)
            connection["teacher_identity"] = str(lesson.teacher_id or "")
            return Response(connection)
        except PermissionDenied as exc:
            raise exc
        except Exception:
            return Response({"detail":"The classroom could not be prepared. Please try again."}, status=status.HTTP_503_SERVICE_UNAVAILABLE)

class PublicLessonHostView(PublicLessonJoinView):
    def post(self, request, lesson_id):
        lesson = self._lesson(lesson_id)
        if not lesson:
            return Response({"detail":"Free lesson not found."}, status=status.HTTP_404_NOT_FOUND)
        supplied = str(request.data.get("host_code", ""))
        expected = os.getenv("SCIENCE_HUB_HOST_CODE", "")
        if not expected or not secrets.compare_digest(supplied, expected):
            return Response({"detail":"The host access code is incorrect."}, status=status.HTTP_403_FORBIDDEN)
        try:
            return Response(self._connection(lesson, f"science-hub-host-{uuid.uuid4().hex[:10]}", "Science Hub Host", host=True))
        except PermissionDenied as exc:
            raise exc
        except Exception:
            return Response({"detail":"The host classroom could not be opened."}, status=status.HTTP_503_SERVICE_UNAVAILABLE)

class LessonListCreateView(generics.ListCreateAPIView):
    serializer_class = LiveLessonSerializer
    permission_classes = [permissions.IsAuthenticated]
    def get_queryset(self):
        _complete_expired_lessons()
        user = self.request.user
        if user.is_staff or user.role == "admin":
            queryset = LiveLesson.objects.select_related("subject", "teacher")
        else:
            queryset = LiveLesson.objects.filter(status=LiveLesson.Status.SCHEDULED).select_related("subject", "teacher")
        term = self.request.query_params.get("search", "").strip()
        if term:
            queryset = queryset.filter(Q(title__icontains=term) | Q(topic__icontains=term) | Q(subtopic__icontains=term) | Q(subject__name__icontains=term) | Q(teacher__first_name__icontains=term) | Q(teacher__last_name__icontains=term))
        return queryset
    @transaction.atomic
    def perform_create(self, serializer):
        user = self.request.user
        if not _is_teacher_role(user):
            raise PermissionDenied("Only approved teachers can start lessons.")
        subject = serializer.validated_data.get("subject")
        is_general_meeting = bool(serializer.validated_data.get("is_general_meeting", False))
        if is_general_meeting and subject is not None:
            raise ValidationError({"subject": "A general meeting cannot be attached to a subject."})
        if not is_general_meeting and (subject is None or not subject.is_active):
            raise ValidationError({"subject": "Choose an active subject for a subject lesson."})
        if not is_general_meeting and not str(serializer.validated_data.get("topic", "")).strip():
            raise ValidationError({"topic": "Enter the topic for this lesson."})
        if not is_general_meeting and not str(serializer.validated_data.get("subtopic", "")).strip():
            raise ValidationError({"subtopic": "Enter the subtopic for this lesson."})
        if serializer.validated_data["starts_at"] < timezone.now() - timedelta(minutes=1):
            raise ValidationError({"starts_at": "A lesson cannot be scheduled in the past."})
        if not 15 <= serializer.validated_data["duration_minutes"] <= 180:
            raise ValidationError({"duration_minutes": "Lesson duration must be between 15 and 180 minutes."})
        # A teacher has one active classroom at a time. Close their previous
        # in-progress lesson before creating the new one; retain records for admin history.
        now = timezone.now()
        previous_lessons = list(
            LiveLesson.objects.select_for_update()
            .filter(teacher=user, status=LiveLesson.Status.SCHEDULED, starts_at__lte=now)
        )
        for previous in previous_lessons:
            meeting = getattr(previous, "meeting", None)
            if meeting and meeting.status == LiveMeeting.Status.CREATED:
                try:
                    end_livekit_room(meeting.room_name)
                except Exception:
                    # Database access is still revoked below even if the video provider
                    # is temporarily unavailable; report operational issues in logs.
                    import logging
                    logging.getLogger(__name__).exception("Could not close previous LiveKit room %s", meeting.room_name)
                meeting.status = LiveMeeting.Status.ENDED
                meeting.ended_at = now
                meeting.save(update_fields=("status", "ended_at"))
            previous.status = LiveLesson.Status.COMPLETED
            previous.save(update_fields=("status",))
        # Free teacher-started classes are public so guests can discover and request entry; paid classes remain subscriber/VIP only.
        is_free = True if is_general_meeting else bool(serializer.validated_data["is_free"])
        serializer.save(teacher=user, is_public=(is_free or is_general_meeting), is_free=is_free, is_general_meeting=is_general_meeting)

class LessonJoinTokenView(APIView):
    permission_classes = [permissions.IsAuthenticated]
    def post(self, request, lesson_id):
        _complete_expired_lessons()
        lesson = LiveLesson.objects.select_related("subject", "teacher").filter(id=lesson_id, status=LiveLesson.Status.SCHEDULED).first()
        if not lesson:
            return Response({"detail": "Lesson not found or unavailable."}, status=status.HTTP_404_NOT_FOUND)
        user = request.user
        # The lesson's teacher foreign key is the authoritative ownership check.
        # Do not require a particular account role: an owner may have been
        # promoted to admin or had their role label changed after creating it.
        is_host = _has_teacher_privileges(user)
        moderation_entry = WaitingRoomEntry.objects.filter(lesson=lesson, participant_identity=str(user.pk)).first()
        # Hosts/admins must never be blocked by a learner moderation record.
        if not is_host and moderation_entry and moderation_entry.status != WaitingRoomEntry.Status.ADMITTED:
            raise PermissionDenied("You are in the waiting room. The teacher must admit you before you can rejoin.")
        # Other teachers still follow the same entitlement rules as learners.
        eligible_learner_role = str(getattr(user, "role", "")).strip().lower() in {"student", "lecturer", "teacher"}
        has_lesson_access = lesson.is_general_meeting or lesson.is_free or user_has_subscription_access(user)
        is_eligible_learner = eligible_learner_role and has_lesson_access
        if not (is_host or is_eligible_learner):
            raise PermissionDenied("You must be this lesson's teacher or have an active subscription/VIP entitlement to join.")
        now = timezone.now()
        if now >= lesson.ends_at:
            _complete_expired_lessons()
            raise PermissionDenied("This lesson has ended. Its classroom link is no longer available.")
        # Only learners are subject to the 15-minute joining window.
        if not is_host and not lesson.is_general_meeting and now < lesson.starts_at - timedelta(minutes=15):
            raise PermissionDenied("This classroom is not within its scheduled join window.")
        try:
            meeting = create_or_get_meeting(lesson)
            connection = issue_livekit_token(user, meeting, is_teacher=is_host)
        except Exception:
            return Response({"detail": "The video room could not be prepared.", "code": "VIDEO_PROVIDER_ERROR"}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        attendance, created = LessonAttendance.objects.get_or_create(lesson=lesson, user=user)
        if not created:
            attendance.last_seen_at = now
            attendance.join_count += 1
            attendance.save(update_fields=("last_seen_at", "join_count"))
        return Response({"lesson": LiveLessonSerializer(lesson).data, "role": "teacher" if is_host else "student", "teacher_identity": str(lesson.teacher_id or ""), "can_publish": True, **connection})

class TeacherScreenShareTokenView(APIView):
    """Issue a short-lived, screen-only LiveKit identity for the lesson teacher."""
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, lesson_id):
        _complete_expired_lessons()
        lesson = LiveLesson.objects.select_related("teacher").filter(
            id=lesson_id, status=LiveLesson.Status.SCHEDULED
        ).first()
        if not lesson:
            return Response({"detail": "Lesson not found or unavailable."}, status=status.HTTP_404_NOT_FOUND)
        if not _has_teacher_privileges(request.user):
            raise PermissionDenied("Only the teacher can share their screen from the Android app.")
        if lesson.ends_at <= timezone.now():
            raise PermissionDenied("This lesson has ended.")
        try:
            meeting = create_or_get_meeting(lesson)
            server_url, key, secret = os.getenv("LIVEKIT_URL"), os.getenv("LIVEKIT_API_KEY"), os.getenv("LIVEKIT_API_SECRET")
            if not all((server_url, key, secret)):
                raise RuntimeError("LiveKit is not configured.")
            from livekit import api
            identity = f"{request.user.pk}-screen"
            grants = api.VideoGrants(
                room_join=True, room=meeting.room_name, can_publish=True,
                can_subscribe=False, can_publish_data=False,
                can_publish_sources=["screen_share"],
            )
            token = (
                api.AccessToken(key, secret).with_identity(identity)
                .with_name((request.user.get_full_name() or request.user.email or "Teacher") + " screen")
                .with_grants(grants).to_jwt()
            )
            return Response({"server_url": server_url, "room_name": meeting.room_name, "token": token, "identity": identity})
        except PermissionDenied:
            raise
        except Exception:
            return Response({"detail": "Could not prepare native screen sharing. Please try again."}, status=status.HTTP_503_SERVICE_UNAVAILABLE)





class LessonMessagesView(APIView):
    """Persisted classroom chat: public messages, private messages and announcements."""

    permission_classes = [permissions.IsAuthenticated]

    def _lesson(self, lesson_id):
        _complete_expired_lessons()
        lesson = LiveLesson.objects.select_related("teacher").filter(
            id=lesson_id, status=LiveLesson.Status.SCHEDULED
        ).first()
        if not lesson or lesson.ends_at <= timezone.now():
            return None
        return lesson

    @staticmethod
    def _is_member(lesson, user):
        if _has_teacher_privileges(user) or user.pk == lesson.teacher_id:
            return True
        return LessonAttendance.objects.filter(lesson=lesson, user=user).exists()

    @staticmethod
    def _serialize(message, viewer):
        sender_role = "teacher" if _has_teacher_privileges(message.sender) or message.sender_id == message.lesson.teacher_id else "student"
        recipient_name = None
        if message.recipient_id:
            recipient_name = message.recipient.get_full_name() or message.recipient.email
        return {
            "id": str(message.id),
            "kind": message.kind,
            "text": message.text,
            "sender_id": str(message.sender_id),
            "sender_name": message.sender.get_full_name() or message.sender.email,
            "sender_role": sender_role,
            "recipient_id": str(message.recipient_id) if message.recipient_id else None,
            "recipient_name": recipient_name,
            "created_at": message.created_at.isoformat(),
            "is_mine": message.sender_id == viewer.pk,
        }

    def get(self, request, lesson_id):
        lesson = self._lesson(lesson_id)
        if not lesson:
            return Response({"detail": "Lesson not found or unavailable."}, status=status.HTTP_404_NOT_FOUND)
        if not self._is_member(lesson, request.user):
            raise PermissionDenied("Join this lesson before accessing its messages.")
        visible = (
            Q(kind=ClassroomMessage.Kind.PUBLIC)
            | Q(kind=ClassroomMessage.Kind.ANNOUNCEMENT)
            | Q(kind=ClassroomMessage.Kind.PRIVATE, sender=request.user)
            | Q(kind=ClassroomMessage.Kind.PRIVATE, recipient=request.user)
        )
        control_prefix = "__LIVELEARN_CLASSROOM_CONTROL__:"
        latest_control = lesson.classroom_messages.filter(
            kind=ClassroomMessage.Kind.ANNOUNCEMENT,
            text__startswith=control_prefix,
        ).order_by("-created_at").first()
        conversation_enabled = not latest_control or latest_control.text.endswith(":enabled")
        latest = list(
            lesson.classroom_messages.filter(visible)
            .exclude(kind=ClassroomMessage.Kind.ANNOUNCEMENT, text__startswith=control_prefix)
            .select_related("sender", "recipient", "lesson")
            .order_by("-created_at")[:200]
        )
        latest.reverse()
        return Response({
            "messages": [self._serialize(item, request.user) for item in latest],
            "conversation_enabled": conversation_enabled,
        })

    def post(self, request, lesson_id):
        lesson = self._lesson(lesson_id)
        if not lesson:
            return Response({"detail": "Lesson not found or unavailable."}, status=status.HTTP_404_NOT_FOUND)
        if not self._is_member(lesson, request.user):
            raise PermissionDenied("Join this lesson before sending a message.")
        is_teacher = _has_teacher_privileges(request.user)
        if request.data.get("action") == "set_conversations":
            if not is_teacher:
                raise PermissionDenied("Only the teacher can enable or disable conversations.")
            enabled = request.data.get("enabled")
            if not isinstance(enabled, bool):
                return Response({"detail": "Choose whether conversations should be enabled."}, status=status.HTTP_400_BAD_REQUEST)
            marker = "__LIVELEARN_CLASSROOM_CONTROL__:" + ("enabled" if enabled else "disabled")
            ClassroomMessage.objects.create(
                lesson=lesson, sender=request.user, kind=ClassroomMessage.Kind.ANNOUNCEMENT, text=marker
            )
            try:
                meeting = getattr(lesson, "meeting", None)
                if meeting:
                    send_livekit_data(meeting, {"type": "classroom_conversations", "enabled": enabled, "lesson_id": str(lesson.id)})
            except Exception:
                import logging
                logging.getLogger(__name__).exception("Could not broadcast classroom conversation setting")
            return Response({"conversation_enabled": enabled})
        latest_control = lesson.classroom_messages.filter(
            kind=ClassroomMessage.Kind.ANNOUNCEMENT,
            text__startswith="__LIVELEARN_CLASSROOM_CONTROL__:",
        ).order_by("-created_at").first()
        conversation_enabled = not latest_control or latest_control.text.endswith(":enabled")
        text = str(request.data.get("text", "")).strip()
        if not text:
            return Response({"detail": "Write a message first."}, status=status.HTTP_400_BAD_REQUEST)
        if len(text) > 1000:
            return Response({"detail": "Messages must be 1,000 characters or fewer."}, status=status.HTTP_400_BAD_REQUEST)
        kind = str(request.data.get("kind", ClassroomMessage.Kind.PUBLIC)).strip() or ClassroomMessage.Kind.PUBLIC
        if kind not in ClassroomMessage.Kind.values:
            return Response({"detail": "Choose a valid message type."}, status=status.HTTP_400_BAD_REQUEST)

        if not conversation_enabled and not is_teacher:
            raise PermissionDenied("The teacher has temporarily disabled classroom conversations.")
        if kind == ClassroomMessage.Kind.ANNOUNCEMENT and not is_teacher:
            raise PermissionDenied("Only the teacher can send classroom announcements.")

        recipient = None
        if kind == ClassroomMessage.Kind.PRIVATE:
            recipient_id = str(request.data.get("recipient_id", "")).strip()
            if not recipient_id:
                return Response({"detail": "Choose who should receive this private message."}, status=status.HTTP_400_BAD_REQUEST)
            recipient = get_user_model().objects.filter(pk=recipient_id).first()
            if not recipient:
                return Response({"detail": "That recipient is not available."}, status=status.HTTP_400_BAD_REQUEST)
            if recipient.pk == request.user.pk:
                return Response({"detail": "Choose someone else for a private message."}, status=status.HTTP_400_BAD_REQUEST)
            if not self._is_member(lesson, recipient):
                raise PermissionDenied("That person is not part of this classroom.")
            # A learner may only privately message the teacher. The teacher may
            # privately reply to any learner who has joined the lesson.
            if not is_teacher and recipient.pk != lesson.teacher_id:
                raise PermissionDenied("Learners can only send private messages to the teacher.")

        message = ClassroomMessage.objects.create(
            lesson=lesson, sender=request.user, recipient=recipient, kind=kind, text=text
        )
        try:
            meeting = getattr(lesson, "meeting", None)
            if meeting:
                targets = [str(recipient.pk)] if recipient else None
                send_livekit_data(
                    meeting,
                    {"type": "classroom_message", "kind": kind, "lesson_id": str(lesson.id)},
                    targets,
                )
        except Exception:
            import logging
            logging.getLogger(__name__).exception("Could not signal classroom message %s", message.id)
        return Response(self._serialize(message, request.user), status=status.HTTP_201_CREATED)


class LessonHandRaiseView(APIView):
    """Persist and broadcast raised hands for a live lesson."""

    permission_classes = [permissions.IsAuthenticated]

    def _lesson(self, lesson_id):
        _complete_expired_lessons()
        lesson = LiveLesson.objects.select_related("teacher").filter(
            id=lesson_id, status=LiveLesson.Status.SCHEDULED
        ).first()
        if not lesson or lesson.ends_at <= timezone.now():
            return None
        return lesson

    @staticmethod
    def _is_member(lesson, user):
        return LessonMessagesView._is_member(lesson, user)

    @staticmethod
    def _serialize(hand, viewer):
        return {
            "user_id": str(hand.user_id),
            "name": hand.user.get_full_name() or hand.user.email,
            "raised_at": hand.raised_at.isoformat(),
            "acknowledged": hand.acknowledged_at is not None,
            "is_mine": hand.user_id == viewer.pk,
        }

    def get(self, request, lesson_id):
        lesson = self._lesson(lesson_id)
        if not lesson:
            return Response({"detail": "Lesson not found or unavailable."}, status=status.HTTP_404_NOT_FOUND)
        if not self._is_member(lesson, request.user):
            raise PermissionDenied("Join this lesson before viewing raised hands.")
        hands = list(
            ClassroomHandRaise.objects.filter(lesson=lesson, is_active=True)
            .select_related("user")
            .order_by("raised_at")
        )
        return Response({
            "hand_raises": [self._serialize(hand, request.user) for hand in hands],
            "is_raised": any(hand.user_id == request.user.pk for hand in hands),
        })

    def post(self, request, lesson_id):
        lesson = self._lesson(lesson_id)
        if not lesson:
            return Response({"detail": "Lesson not found or unavailable."}, status=status.HTTP_404_NOT_FOUND)
        if not self._is_member(lesson, request.user):
            raise PermissionDenied("Join this lesson before raising your hand.")
        is_teacher = _has_teacher_privileges(request.user)
        target_id = str(request.data.get("user_id", "")).strip()

        # A teacher can dismiss any learner's raised hand.
        if target_id and is_teacher:
            hand = ClassroomHandRaise.objects.filter(
                lesson=lesson, user_id=target_id, is_active=True
            ).first()
            if not hand:
                return Response({"detail": "That hand is no longer raised."}, status=status.HTTP_404_NOT_FOUND)
            hand.is_active = False
            hand.acknowledged_at = timezone.now()
            hand.save(update_fields=("is_active", "acknowledged_at", "updated_at"))
            self._signal(lesson, [target_id], {"type": "hand_raise", "user_id": target_id, "raised": False, "lesson_id": str(lesson.id)})
            return Response({"user_id": target_id, "is_raised": False})

        if _has_teacher_privileges(request.user):
            return Response({"detail": "Teachers do not need to raise a hand."}, status=status.HTTP_400_BAD_REQUEST)

        raised = request.data.get("raised")
        if raised is None:
            raised = not ClassroomHandRaise.objects.filter(
                lesson=lesson, user=request.user, is_active=True
            ).exists()
        raised = bool(raised)
        hand, _ = ClassroomHandRaise.objects.update_or_create(
            lesson=lesson,
            user=request.user,
            defaults={
                "is_active": raised,
                "acknowledged_at": None if raised else timezone.now(),
                "raised_at": timezone.now(),
            },
        )
        self._signal(
            lesson,
            [str(lesson.teacher_id)] if lesson.teacher_id else None,
            {"type": "hand_raise", "user_id": str(request.user.pk), "raised": raised, "lesson_id": str(lesson.id)},
        )
        return Response({
            "user_id": str(request.user.pk),
            "is_raised": raised,
            "raised_at": hand.raised_at.isoformat() if raised else None,
        })

    @staticmethod
    def _signal(lesson, targets, payload):
        try:
            meeting = getattr(lesson, "meeting", None)
            if meeting:
                send_livekit_data(meeting, payload, targets)
        except Exception:
            import logging
            logging.getLogger(__name__).exception("Could not signal hand raise for lesson %s", lesson.id)


class TeacherParticipantModerationView(APIView):
    """Server-authorized teacher moderation of a connected participant."""

    permission_classes = [permissions.IsAuthenticated]
    ACTIONS = {"remove", "mute_audio", "stop_video", "stop_screen_share", "allow_speaking", "revoke_speaking"}

    def post(self, request, lesson_id):
        _complete_expired_lessons()
        lesson = LiveLesson.objects.select_related("teacher").filter(
            id=lesson_id, status=LiveLesson.Status.SCHEDULED
        ).first()
        if not lesson:
            return Response({"detail": "Lesson not found or unavailable."}, status=status.HTTP_404_NOT_FOUND)
        if not _has_teacher_privileges(request.user):
            raise PermissionDenied("Only approved teachers can manage participants.")
        identity = str(request.data.get("participant_identity", "")).strip()
        action = str(request.data.get("action", "")).strip()
        if not identity or identity == str(request.user.pk):
            return Response({"detail": "Choose a participant other than yourself."}, status=status.HTTP_400_BAD_REQUEST)
        if action not in self.ACTIONS:
            return Response({"detail": "Unknown participant action."}, status=status.HTTP_400_BAD_REQUEST)
        meeting = getattr(lesson, "meeting", None)
        if not meeting:
            return Response({"detail": "The live meeting is not ready."}, status=status.HTTP_409_CONFLICT)
        try:
            if action == "remove":
                remove_livekit_participant(meeting, identity)
            elif action in ("allow_speaking", "revoke_speaking"):
                allowed = action == "allow_speaking"
                set_livekit_participant_publish_permission(meeting, identity, allowed)
                self._signal(meeting, [identity], {
                    "type": "speaking_permission",
                    "allow": allowed,
                    "lesson_id": str(lesson.id),
                })
            else:
                scope = {"mute_audio": "audio", "stop_video": "video", "stop_screen_share": "screen"}[action]
                mute_livekit_participant_tracks(meeting, identity, scope)
                self._signal(meeting, [identity], {
                    "type": "media_control",
                    "action": action,
                    "lesson_id": str(lesson.id),
                })
        except Exception:
            import logging
            logging.getLogger(__name__).exception("Participant moderation failed for %s", identity)
            return Response({"detail": "Could not complete that action. Please try again."}, status=status.HTTP_502_BAD_GATEWAY)
        return Response({"participant_identity": identity, "action": action})

    @staticmethod
    def _signal(meeting, targets, payload):
        try:
            send_livekit_data(meeting, payload, targets)
        except Exception:
            import logging
            logging.getLogger(__name__).exception("Could not signal participant control")


class LessonLeaveView(APIView):
    """Record that a participant left and detach them from the live room."""

    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, lesson_id):
        lesson = LiveLesson.objects.filter(id=lesson_id).first()
        if not lesson:
            return Response({"detail": "Lesson not found."}, status=status.HTTP_404_NOT_FOUND)
        LessonAttendance.objects.filter(lesson=lesson, user=request.user).update(last_seen_at=timezone.now())
        meeting = getattr(lesson, "meeting", None)
        if meeting and meeting.status == LiveMeeting.Status.CREATED:
            try:
                remove_livekit_participant(meeting, str(request.user.pk))
            except Exception:
                # The client is about to disconnect anyway; failing to remove it
                # from LiveKit must not block leaving the classroom.
                pass
        return Response({"left": True})


def _verify_public_host_code(request):
    supplied = str(request.data.get("host_code", ""))
    expected = os.getenv("SCIENCE_HUB_HOST_CODE", "")
    return bool(expected and secrets.compare_digest(supplied, expected))


class PublicWaitingRoomRequestView(APIView):
    permission_classes = [permissions.AllowAny]
    def post(self, request, lesson_id):
        lesson = PublicLessonJoinView()._lesson(lesson_id)
        if not lesson:
            return Response({"detail": "Free lesson not found."}, status=status.HTTP_404_NOT_FOUND)
        if timezone.now() >= lesson.ends_at:
            _complete_expired_lessons()
            raise PermissionDenied("This lesson has ended. Its waiting room is closed.")
        name = str(request.data.get("name", "")).strip()[:120] or "Student"
        entry = WaitingRoomEntry.objects.create(
            lesson=lesson, participant_identity="guest-" + uuid.uuid4().hex[:20],
            participant_name=name,
        )
        return Response({"request_id": str(entry.id), "status": entry.status}, status=status.HTTP_201_CREATED)


class PublicWaitingRoomStatusView(APIView):
    permission_classes = [permissions.AllowAny]
    def get(self, request, lesson_id, request_id):
        _complete_expired_lessons()
        entry = WaitingRoomEntry.objects.select_related("lesson").filter(id=request_id, lesson_id=lesson_id).first()
        if not entry:
            return Response({"detail": "Waiting room request not found."}, status=status.HTTP_404_NOT_FOUND)
        if entry.lesson.status != LiveLesson.Status.SCHEDULED or entry.lesson.ends_at <= timezone.now():
            return Response({"detail": "This lesson has ended. Its classroom link is no longer available."}, status=status.HTTP_410_GONE)
        payload = {"status": entry.status, "participant_name": entry.participant_name}
        if entry.status == WaitingRoomEntry.Status.ADMITTED:
            try:
                meeting = create_or_get_meeting(entry.lesson)
                payload.update(issue_livekit_guest_token(entry.participant_identity, entry.participant_name, meeting))
                payload.update({"role": "student", "teacher_identity": str(entry.lesson.teacher_id or ""), "lesson": LiveLessonSerializer(entry.lesson).data})
            except Exception:
                return Response({"detail": "Your place was approved, but the classroom is preparing. Please retry."}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        return Response(payload)


class PublicWaitingRoomQueueView(APIView):
    permission_classes = [permissions.AllowAny]
    def post(self, request, lesson_id):
        lesson = PublicLessonJoinView()._lesson(lesson_id)
        if not lesson:
            return Response({"detail": "Free lesson not found."}, status=status.HTTP_404_NOT_FOUND)
        if not _verify_public_host_code(request):
            return Response({"detail": "Host access code is incorrect."}, status=status.HTTP_403_FORBIDDEN)
        entries = WaitingRoomEntry.objects.filter(lesson=lesson, status=WaitingRoomEntry.Status.WAITING).order_by("requested_at")
        return Response({"requests": [{"id": str(e.id), "name": e.participant_name, "requested_at": e.requested_at} for e in entries]})


class PublicWaitingRoomDecisionView(APIView):
    permission_classes = [permissions.AllowAny]
    def post(self, request, lesson_id, request_id):
        lesson = PublicLessonJoinView()._lesson(lesson_id)
        if not lesson:
            return Response({"detail": "Free lesson not found."}, status=status.HTTP_404_NOT_FOUND)
        if not _verify_public_host_code(request):
            return Response({"detail": "Host access code is incorrect."}, status=status.HTTP_403_FORBIDDEN)
        entry = WaitingRoomEntry.objects.filter(id=request_id, lesson=lesson, status=WaitingRoomEntry.Status.WAITING).first()
        if not entry:
            return Response({"detail": "This request is no longer waiting."}, status=status.HTTP_404_NOT_FOUND)
        decision = request.data.get("decision")
        if decision not in ("admit", "deny"):
            return Response({"detail": "Decision must be admit or deny."}, status=status.HTTP_400_BAD_REQUEST)
        entry.status = WaitingRoomEntry.Status.ADMITTED if decision == "admit" else WaitingRoomEntry.Status.DENIED
        entry.decided_at = timezone.now()
        entry.save(update_fields=("status", "decided_at"))
        return Response({"id": str(entry.id), "status": entry.status})


class TeacherWaitingRoomQueueView(APIView):
    permission_classes = [permissions.IsAuthenticated]
    def get(self, request, lesson_id):
        _complete_expired_lessons()
        lesson = LiveLesson.objects.filter(id=lesson_id).first()
        if not lesson:
            return Response({"detail":"Lesson not found."}, status=status.HTTP_404_NOT_FOUND)
        if lesson.status != LiveLesson.Status.SCHEDULED:
            return Response({"detail":"This lesson has ended; its waiting room is closed."}, status=status.HTTP_410_GONE)
        if not _has_teacher_privileges(request.user):
            raise PermissionDenied("Only this lesson's teacher can manage its waiting room.")
        entries = WaitingRoomEntry.objects.filter(lesson=lesson, status=WaitingRoomEntry.Status.WAITING).order_by("requested_at")
        return Response({"requests":[{"id":str(e.id),"name":e.participant_name,"requested_at":e.requested_at} for e in entries]})

class TeacherWaitingRoomDecisionView(APIView):
    permission_classes = [permissions.IsAuthenticated]
    def post(self, request, lesson_id, request_id):
        _complete_expired_lessons()
        lesson = LiveLesson.objects.filter(id=lesson_id).first()
        if not lesson:
            return Response({"detail":"Lesson not found."}, status=status.HTTP_404_NOT_FOUND)
        if not _has_teacher_privileges(request.user):
            raise PermissionDenied("Only this lesson's teacher can manage its waiting room.")
        entry = WaitingRoomEntry.objects.filter(id=request_id, lesson=lesson, status=WaitingRoomEntry.Status.WAITING).first()
        if not entry:
            return Response({"detail":"This participant is no longer waiting."}, status=status.HTTP_404_NOT_FOUND)
        decision = request.data.get("decision")
        if decision not in ("admit", "deny"):
            return Response({"detail":"Decision must be admit or deny."}, status=status.HTTP_400_BAD_REQUEST)
        entry.status = WaitingRoomEntry.Status.ADMITTED if decision == "admit" else WaitingRoomEntry.Status.DENIED
        entry.decided_at = timezone.now()
        entry.save(update_fields=("status","decided_at"))
        return Response({"id":str(entry.id),"status":entry.status})

class TeacherMoveParticipantToWaitingRoomView(APIView):
    permission_classes = [permissions.IsAuthenticated]
    def post(self, request, lesson_id):
        _complete_expired_lessons()
        lesson = LiveLesson.objects.select_related("teacher").filter(id=lesson_id, status=LiveLesson.Status.SCHEDULED).first()
        if not lesson:
            return Response({"detail":"Lesson not found or unavailable."}, status=status.HTTP_404_NOT_FOUND)
        if not _has_teacher_privileges(request.user):
            raise PermissionDenied("Only this lesson's teacher can move participants to the waiting room.")
        identity = str(request.data.get("participant_identity","")).strip()
        name = str(request.data.get("participant_name","")).strip()[:120] or "Participant"
        if not identity or identity == str(request.user.pk):
            return Response({"detail":"Choose a participant other than yourself."}, status=status.HTTP_400_BAD_REQUEST)
        meeting = getattr(lesson, "meeting", None)
        if not meeting:
            return Response({"detail":"The live meeting is not ready."}, status=status.HTTP_409_CONFLICT)
        try:
            remove_livekit_participant(meeting, identity)
        except Exception:
            return Response({"detail":"Could not move this participant out of the live room. Please try again."}, status=status.HTTP_502_BAD_GATEWAY)
        entry, created = WaitingRoomEntry.objects.get_or_create(
            participant_identity=identity,
            defaults={"lesson":lesson,"participant_name":name,"status":WaitingRoomEntry.Status.WAITING},
        )
        if not created:
            entry.lesson=lesson
            entry.participant_name=name
            entry.status=WaitingRoomEntry.Status.WAITING
            entry.decided_at=None
            entry.save(update_fields=("lesson","participant_name","status","decided_at"))
        return Response({"request_id":str(entry.id),"status":entry.status},status=status.HTTP_201_CREATED)


class TeacherSpeakingPermissionView(APIView):
    permission_classes = [permissions.IsAuthenticated]
    def post(self, request, lesson_id):
        _complete_expired_lessons()
        lesson = LiveLesson.objects.filter(id=lesson_id, status=LiveLesson.Status.SCHEDULED).first()
        if not lesson:
            return Response({"detail":"Lesson not found or unavailable."}, status=status.HTTP_404_NOT_FOUND)
        if not _has_teacher_privileges(request.user):
            raise PermissionDenied("Only approved teachers can control who speaks.")
        identity = str(request.data.get("participant_identity","")).strip()
        allowed = request.data.get("allow") is True
        if not identity or identity == str(request.user.pk):
            return Response({"detail":"Choose a learner in this lesson."}, status=status.HTTP_400_BAD_REQUEST)
        meeting = getattr(lesson,"meeting",None)
        if not meeting:
            return Response({"detail":"The live meeting is not ready."}, status=status.HTTP_409_CONFLICT)
        try:
            set_livekit_participant_publish_permission(meeting, identity, allowed)
        except Exception:
            return Response({"detail":"Could not update the learner's microphone permission."}, status=status.HTTP_502_BAD_GATEWAY)

        # Send an explicit, targeted classroom event as well as changing the
        # LiveKit publish permission. Native Android clients rely on this event
        # to display the invitation and enable the microphone action.
        try:
            send_livekit_data(
                meeting,
                {
                    "type": "speaking_permission",
                    "allow": allowed,
                    "lesson_id": str(lesson.id),
                },
                [identity],
            )
        except Exception:
            import logging
            logging.getLogger(__name__).exception(
                "Could not notify participant %s about speaking permission", identity
            )
        return Response({"participant_identity":identity,"can_speak":allowed})


class TeacherEndLessonView(APIView):
    """End the lesson record and close its LiveKit room when possible."""

    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, lesson_id):
        lesson = (
            LiveLesson.objects.select_related("teacher")
            .filter(id=lesson_id)
            .first()
        )
        if not lesson:
            return Response({"detail": "Lesson not found."}, status=status.HTTP_404_NOT_FOUND)
        if not _has_teacher_privileges(request.user):
            raise PermissionDenied("Only approved teachers can end live sessions.")
        if lesson.status == LiveLesson.Status.COMPLETED:
            return Response({"ended": True, "status": lesson.status, "already_ended": True})
        if lesson.status == LiveLesson.Status.CANCELLED:
            return Response({"detail": "This lesson has been cancelled."}, status=status.HTTP_409_CONFLICT)

        # Close the LiveKit room before updating the database, but do not leave
        # the teacher trapped in a live lesson if the provider API is unavailable.
        meeting = LiveMeeting.objects.filter(lesson=lesson).first()
        room_closed = True
        if meeting and meeting.status == LiveMeeting.Status.CREATED:
            try:
                stop_livekit_recording(lesson)
            except Exception:
                import logging
                logging.getLogger(__name__).exception("Could not stop recording for lesson %s", lesson.id)
            try:
                end_livekit_room(meeting.room_name)
            except Exception:
                import logging
                room_closed = False
                logging.getLogger(__name__).exception(
                    "LiveKit room closure failed for lesson %s (%s); completing lesson record anyway.",
                    lesson.id,
                    meeting.room_name,
                )

        now = timezone.now()
        if meeting and meeting.status == LiveMeeting.Status.CREATED:
            meeting.status = LiveMeeting.Status.ENDED
            meeting.ended_at = now
            meeting.save(update_fields=("status", "ended_at"))
        lesson.status = LiveLesson.Status.COMPLETED
        lesson.save(update_fields=("status",))
        return Response({
            "ended": True,
            "status": lesson.status,
            "room_closed": room_closed,
        })



class LessonParticipantSubscriptionStatusView(APIView):
    """Return subscription badges for the current classroom participants."""
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, lesson_id):
        lesson = LiveLesson.objects.filter(id=lesson_id, status=LiveLesson.Status.SCHEDULED).first()
        if not lesson or lesson.ends_at <= timezone.now():
            return Response({"subscribed_users": []})
        if not LessonMessagesView._is_member(lesson, request.user) and not _has_teacher_privileges(request.user):
            raise PermissionDenied("Join this lesson before viewing participant subscription badges.")
        User = get_user_model()
        participant_ids = request.query_params.getlist("identity")
        if not participant_ids:
            return Response({"subscribed_users": []})
        users = User.objects.filter(pk__in=participant_ids)
        subscribed = [str(user.pk) for user in users if user_has_subscription_access(user)]
        return Response({"subscribed_users": subscribed})


class LessonRecordingsRemovedView(APIView):
    """Recordings were removed from LiveLearn.

    This compatibility endpoint returns an empty collection so older web and
    Android clients show an empty state instead of an error. It never exposes
    stored recordings and no new recordings are created.
    """

    permission_classes = [permissions.AllowAny]

    def get(self, request):
        return Response({"results": [], "detail": "Lesson recordings are no longer available."})


BOOK_CONTENT_TYPES = {
    "application/pdf",
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/gif",
}
BOOK_MAX_BYTES = 30 * 1024 * 1024


def _book_payload(book):
    return LibraryBookSerializer(book).data if book else None


class LibraryBookListView(APIView):
    """Teacher-owned classroom library. Every signed-in learner can read it."""

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        books = LibraryBook.objects.filter(is_active=True).select_related("teacher", "subject")
        search = (request.query_params.get("search") or "").strip()
        if search:
            books = books.filter(
                Q(title__icontains=search)
                | Q(author__icontains=search)
                | Q(description__icontains=search)
            )
        if request.query_params.get("mine") in {"1", "true"}:
            books = books.filter(teacher=request.user)
        return Response({"books": LibraryBookSerializer(books[:300], many=True).data})

    def post(self, request):
        if not _has_teacher_privileges(request.user):
            raise PermissionDenied("Only teachers can upload books to the library.")
        upload = request.FILES.get("file")
        if not upload:
            raise ValidationError({"file": "Choose a PDF or image file to upload."})
        if upload.size > BOOK_MAX_BYTES:
            raise ValidationError({"file": "Books must be smaller than 30 MB."})
        content_type = (upload.content_type or "").split(";")[0].strip().lower()
        if not content_type:
            import mimetypes
            content_type = mimetypes.guess_type(upload.name)[0] or ""
        if content_type not in BOOK_CONTENT_TYPES:
            raise ValidationError({"file": "Upload a PDF, PNG, JPG, WEBP or GIF book."})
        title = (request.data.get("title") or Path(upload.name).stem or "Untitled book").strip()[:180]
        author = (request.data.get("author") or "").strip()[:160]
        description = (request.data.get("description") or "").strip()
        subject = None
        subject_id = (request.data.get("subject") or "").strip()
        if subject_id:
            subject = Subject.objects.filter(id=subject_id).first()
        book = LibraryBook.objects.create(
            teacher=request.user,
            subject=subject,
            title=title or "Untitled book",
            author=author,
            description=description,
            file=upload,
            original_name=upload.name[:255],
            content_type=content_type,
            file_size=upload.size,
        )
        return Response({"book": LibraryBookSerializer(book).data}, status=status.HTTP_201_CREATED)


class LibraryBookDetailView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def delete(self, request, book_id):
        book = LibraryBook.objects.filter(id=book_id).first()
        if not book:
            return Response({"detail": "Book not found."}, status=status.HTTP_404_NOT_FOUND)
        if book.teacher_id != request.user.pk and not _has_teacher_privileges(request.user):
            raise PermissionDenied("You can only remove books you uploaded.")
        book.is_active = False
        book.save(update_fields=("is_active",))
        if book.file:
            book.file.delete(save=False)
        book.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class LibraryBookFileView(APIView):
    """Stream a private library file to an authenticated reader."""

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, book_id):
        book = LibraryBook.objects.filter(id=book_id, is_active=True).first()
        if not book or not book.file:
            return Response({"detail": "Book not found."}, status=status.HTTP_404_NOT_FOUND)
        as_attachment = request.query_params.get("download") in {"1", "true"}
        return FileResponse(
            book.file.open("rb"),
            content_type=book.content_type or "application/octet-stream",
            as_attachment=as_attachment,
            filename=book.original_name or book.file.name.rsplit("/", 1)[-1],
        )


class LessonBookShareView(APIView):
    """Project one library book to the classroom screen."""

    permission_classes = [permissions.IsAuthenticated]

    def _lesson(self, lesson_id):
        _complete_expired_lessons()
        lesson = LiveLesson.objects.filter(id=lesson_id, status=LiveLesson.Status.SCHEDULED).first()
        if not lesson or lesson.ends_at <= timezone.now():
            return None
        return lesson

    def _member(self, lesson, user):
        return _has_teacher_privileges(user) or LessonAttendance.objects.filter(lesson=lesson, user=user).exists()

    def get(self, request, lesson_id):
        lesson = self._lesson(lesson_id)
        if not lesson:
            return Response({"book": None})
        if not self._member(lesson, request.user):
            raise PermissionDenied("Join this lesson before viewing the shared book.")
        share = LessonBookShare.objects.select_related("book", "book__subject", "book__teacher").filter(lesson=lesson, is_active=True).first()
        if not share or not share.book or not share.book.is_active:
            return Response({"book": None})
        return Response({"book": LibraryBookSerializer(share.book).data, "shared_at": share.shared_at.isoformat()})

    def post(self, request, lesson_id):
        lesson = self._lesson(lesson_id)
        if not lesson:
            return Response({"detail": "Lesson not found or unavailable."}, status=status.HTTP_404_NOT_FOUND)
        if not _has_teacher_privileges(request.user):
            raise PermissionDenied("Only the teacher can share a book.")
        book_id = request.data.get("book_id")
        share = LessonBookShare.objects.filter(lesson=lesson).first()
        if not book_id:
            if share:
                share.is_active = False
                share.save(update_fields=("is_active", "shared_at"))
            meeting = getattr(lesson, "meeting", None)
            if meeting:
                send_livekit_data(meeting, {"type": "lesson_book", "book": None})
            return Response({"book": None})
        book = LibraryBook.objects.filter(id=book_id, is_active=True).first()
        if not book:
            return Response({"detail": "Book not found in the library."}, status=status.HTTP_404_NOT_FOUND)
        if share:
            share.book = book
            share.shared_by = request.user
            share.is_active = True
            share.save(update_fields=("book", "shared_by", "is_active", "shared_at"))
        else:
            share = LessonBookShare.objects.create(lesson=lesson, book=book, shared_by=request.user)
        meeting = getattr(lesson, "meeting", None)
        if meeting:
            send_livekit_data(meeting, {"type": "lesson_book", "book": LibraryBookSerializer(book).data})
        return Response({"book": LibraryBookSerializer(book).data})


class ClassroomFeedbackView(APIView):
    """Feature suggestions and bug reports from learners and teachers."""

    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        kind = str(request.data.get("kind") or "").strip().lower()
        if kind not in ClassroomFeedback.Kind.values:
            raise ValidationError({"kind": "Choose whether this is a suggestion or a bug report."})
        message = str(request.data.get("message") or "").strip()
        if len(message) < 5:
            raise ValidationError({"message": "Tell us a little more so we can act on it."})
        lesson = None
        lesson_id = str(request.data.get("lesson_id") or "").strip()
        if lesson_id:
            lesson = LiveLesson.objects.filter(id=lesson_id).first()
        entry = ClassroomFeedback.objects.create(
            user=request.user,
            lesson=lesson,
            kind=kind,
            message=message[:4000],
            page=str(request.data.get("page") or "")[:160],
        )
        return Response({"id": str(entry.id), "detail": "Thank you. Your feedback has been sent."}, status=status.HTTP_201_CREATED)

