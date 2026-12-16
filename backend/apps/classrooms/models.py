import uuid
from django.conf import settings
from django.db import models
from django.utils import timezone

class Subject(models.Model):
    class Level(models.TextChoices):
        LOWER = "lower", "S1–S4"
        UPPER = "upper", "S5–S6"
        BOTH = "both", "S1–S6"
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=100, unique=True)
    code = models.SlugField(max_length=30, unique=True)
    level = models.CharField(max_length=10, choices=Level.choices, default=Level.BOTH)
    description = models.TextField(blank=True)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    class Meta:
        ordering = ("name",)
    def __str__(self):
        return self.name

class SubjectTeachingAssignment(models.Model):
    subject = models.OneToOneField(Subject, on_delete=models.CASCADE, related_name="teaching_assignment")
    lecturer = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="subject_assignments")
    assigned_at = models.DateTimeField(auto_now_add=True)
    assigned_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="made_subject_assignments")
    def __str__(self):
        return f"{self.subject} — {self.lecturer}"

class SubjectEnrolment(models.Model):
    class Status(models.TextChoices):
        PENDING = "pending", "Pending payment/verification"
        ACTIVE = "active", "Active"
        SUSPENDED = "suspended", "Suspended"
        COMPLETED = "completed", "Completed"
    student = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="subject_enrolments")
    subject = models.ForeignKey(Subject, on_delete=models.CASCADE, related_name="enrolments")
    status = models.CharField(max_length=12, choices=Status.choices, default=Status.PENDING)
    enrolled_at = models.DateTimeField(auto_now_add=True)
    class Meta:
        constraints = [models.UniqueConstraint(fields=("student", "subject"), name="unique_student_subject_enrolment")]
    def __str__(self):
        return f"{self.student} — {self.subject} ({self.status})"

class LiveLesson(models.Model):
    class Status(models.TextChoices):
        SCHEDULED = "scheduled", "Scheduled"
        CANCELLED = "cancelled", "Cancelled"
        COMPLETED = "completed", "Completed"
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    subject = models.ForeignKey(Subject, on_delete=models.PROTECT, related_name="lessons", null=True, blank=True)
    is_general_meeting = models.BooleanField(default=False)
    teacher = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.PROTECT, related_name="taught_lessons")
    title = models.CharField(max_length=180)
    description = models.TextField(blank=True)
    topic = models.CharField(max_length=160, blank=True)
    subtopic = models.CharField(max_length=180, blank=True)
    starts_at = models.DateTimeField()
    duration_minutes = models.PositiveSmallIntegerField(default=60)
    status = models.CharField(max_length=12, choices=Status.choices, default=Status.SCHEDULED)
    is_public = models.BooleanField(default=False)
    is_free = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    class Meta:
        ordering = ("starts_at",)
    @property
    def ends_at(self):
        from datetime import timedelta
        return self.starts_at + timedelta(minutes=self.duration_minutes)
    def __str__(self):
        return f"{self.subject or 'General Meeting'}: {self.title}"

class LiveMeeting(models.Model):
    class Provider(models.TextChoices):
        LIVEKIT = "livekit", "LiveKit Cloud"
        DAILY = "daily", "Daily.co"
    class Status(models.TextChoices):
        CREATED = "created", "Created"
        ENDED = "ended", "Ended"
    lesson = models.OneToOneField(LiveLesson, on_delete=models.CASCADE, related_name="meeting")
    provider = models.CharField(max_length=12, choices=Provider.choices, default=Provider.LIVEKIT)
    room_name = models.CharField(max_length=120, unique=True)
    status = models.CharField(max_length=12, choices=Status.choices, default=Status.CREATED)
    created_at = models.DateTimeField(auto_now_add=True)
    ended_at = models.DateTimeField(null=True, blank=True)
    def __str__(self):
        return f"{self.provider}: {self.room_name}"

class LessonAttendance(models.Model):
    lesson = models.ForeignKey(LiveLesson, on_delete=models.CASCADE, related_name="attendance")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="lesson_attendance")
    first_joined_at = models.DateTimeField(default=timezone.now)
    last_seen_at = models.DateTimeField(default=timezone.now)
    join_count = models.PositiveSmallIntegerField(default=1)
    class Meta:
        constraints = [models.UniqueConstraint(fields=("lesson", "user"), name="unique_lesson_attendance")]
    def __str__(self):
        return f"{self.user} — {self.lesson}"


class WaitingRoomEntry(models.Model):
    class Status(models.TextChoices):
        WAITING = "waiting", "Waiting"
        ADMITTED = "admitted", "Admitted"
        DENIED = "denied", "Denied"
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    lesson = models.ForeignKey(LiveLesson, on_delete=models.CASCADE, related_name="waiting_room_entries")
    participant_identity = models.CharField(max_length=80, unique=True)
    participant_name = models.CharField(max_length=120, default="Student")
    status = models.CharField(max_length=12, choices=Status.choices, default=Status.WAITING)
    requested_at = models.DateTimeField(auto_now_add=True)
    decided_at = models.DateTimeField(null=True, blank=True)
    class Meta:
        ordering = ("requested_at",)
    def __str__(self):
        return f"{self.participant_name} — {self.lesson} ({self.status})"

class ClassroomMessage(models.Model):
    class Kind(models.TextChoices):
        PUBLIC = "public", "Public message"
        PRIVATE = "private", "Private message"
        ANNOUNCEMENT = "announcement", "Announcement"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    lesson = models.ForeignKey(LiveLesson, on_delete=models.CASCADE, related_name="classroom_messages")
    sender = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="sent_classroom_messages")
    recipient = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.CASCADE, related_name="received_classroom_messages")
    kind = models.CharField(max_length=16, choices=Kind.choices)
    text = models.CharField(max_length=1000)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-created_at",)

    def __str__(self):
        return f"{self.kind}: {self.sender} — {self.lesson}"


class ClassroomHandRaise(models.Model):
    """Persisted hand-raise state so a teacher never misses a request."""

    lesson = models.ForeignKey(LiveLesson, on_delete=models.CASCADE, related_name="hand_raises")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="classroom_hand_raises")
    raised_at = models.DateTimeField(default=timezone.now)
    acknowledged_at = models.DateTimeField(null=True, blank=True)
    is_active = models.BooleanField(default=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("raised_at",)
        constraints = [
            models.UniqueConstraint(fields=("lesson", "user"), name="unique_lesson_hand_raise")
        ]

    def __str__(self):
        return f"{self.user} — {self.lesson} ({'raised' if self.is_active else 'lowered'})"


class LessonRecording(models.Model):
    class Status(models.TextChoices):
        STARTING = "starting", "Starting"
        RECORDING = "recording", "Recording"
        PROCESSING = "processing", "Processing"
        READY = "ready", "Ready"
        FAILED = "failed", "Failed"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    lesson = models.ForeignKey(LiveLesson, on_delete=models.CASCADE, related_name="recordings")
    egress_id = models.CharField(max_length=120, blank=True, db_index=True)
    object_key = models.CharField(max_length=500, blank=True, unique=True)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.STARTING)
    is_enabled = models.BooleanField(default=True)
    duration_seconds = models.PositiveIntegerField(default=0)
    file_size_bytes = models.PositiveBigIntegerField(default=0)
    error_message = models.CharField(max_length=500, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    completed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ("-created_at",)

    def __str__(self):
        return f"Recording: {self.lesson.title} ({self.status})"


class LibraryBook(models.Model):
    """A book uploaded by a teacher and available in the classroom library."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    teacher = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="library_books")
    subject = models.ForeignKey(Subject, null=True, blank=True, on_delete=models.SET_NULL, related_name="library_books")
    title = models.CharField(max_length=180)
    author = models.CharField(max_length=160, blank=True)
    description = models.TextField(blank=True)
    file = models.FileField(upload_to="library/books/")
    original_name = models.CharField(max_length=255, blank=True)
    content_type = models.CharField(max_length=120, blank=True)
    file_size = models.PositiveBigIntegerField(default=0)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-created_at",)

    def __str__(self):
        return f"{self.title} — {self.teacher}"


class LessonBookShare(models.Model):
    """The book currently projected to a live classroom."""

    lesson = models.OneToOneField(LiveLesson, on_delete=models.CASCADE, related_name="book_share")
    book = models.ForeignKey(LibraryBook, on_delete=models.CASCADE, related_name="lesson_shares")
    shared_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="shared_library_books")
    shared_at = models.DateTimeField(auto_now=True)
    is_active = models.BooleanField(default=True)

    def __str__(self):
        return f"{self.book.title} — {self.lesson}"


class ClassroomFeedback(models.Model):
    class Kind(models.TextChoices):
        SUGGESTION = "suggestion", "Feature suggestion"
        BUG = "bug", "Bug report"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="classroom_feedback")
    lesson = models.ForeignKey(LiveLesson, null=True, blank=True, on_delete=models.SET_NULL, related_name="feedback")
    kind = models.CharField(max_length=16, choices=Kind.choices)
    message = models.TextField()
    page = models.CharField(max_length=160, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-created_at",)

    def __str__(self):
        return f"{self.kind}: {self.message[:60]}"
