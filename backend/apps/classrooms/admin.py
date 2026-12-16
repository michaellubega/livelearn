from django.contrib import admin

from .models import (
    LessonAttendance,
    LiveLesson,
    LiveMeeting,
    Subject,
    SubjectEnrolment,
    WaitingRoomEntry,
    LessonRecording,
    LibraryBook,
    ClassroomFeedback,
)


@admin.register(Subject)
class SubjectAdmin(admin.ModelAdmin):
    list_display = ("name", "code", "level", "is_active", "created_at")
    list_filter = ("level", "is_active")
    search_fields = ("name", "code", "description")
    ordering = ("name",)
    list_editable = ("is_active",)
    list_per_page = 30


@admin.register(SubjectEnrolment)
class EnrolmentAdmin(admin.ModelAdmin):
    list_display = ("student", "subject", "status", "enrolled_at")
    list_filter = ("status", "subject", "enrolled_at")
    search_fields = ("student__email", "student__phone_number", "subject__name")
    autocomplete_fields = ("student", "subject")
    date_hierarchy = "enrolled_at"
    list_per_page = 30


@admin.register(LiveLesson)
class LiveLessonAdmin(admin.ModelAdmin):
    list_display = (
        "title",
        "topic",
        "subtopic",
        "subject",
        "teacher",
        "starts_at",
        "duration_minutes",
        "status",
        "is_free",
        "is_public",
    )
    list_filter = ("status", "subject", "is_free", "is_public", "starts_at")
    search_fields = ("title", "description", "topic", "subtopic", "teacher__email", "subject__name")
    autocomplete_fields = ("subject", "teacher")
    date_hierarchy = "starts_at"
    list_editable = ("status", "is_free", "is_public")
    list_per_page = 30


@admin.register(LiveMeeting)
class LiveMeetingAdmin(admin.ModelAdmin):
    list_display = ("lesson", "provider", "room_name", "status", "created_at", "ended_at")
    list_filter = ("provider", "status", "created_at")
    search_fields = ("lesson__title", "room_name")
    readonly_fields = ("created_at",)
    list_per_page = 30


@admin.register(LessonAttendance)
class LessonAttendanceAdmin(admin.ModelAdmin):
    list_display = ("lesson", "user", "first_joined_at", "last_seen_at", "join_count")
    list_filter = ("first_joined_at", "lesson__subject")
    search_fields = ("lesson__title", "user__email", "user__phone_number")
    autocomplete_fields = ("lesson", "user")
    date_hierarchy = "first_joined_at"
    list_per_page = 50


@admin.register(WaitingRoomEntry)
class WaitingRoomEntryAdmin(admin.ModelAdmin):
    list_display = ("participant_name", "lesson", "status", "requested_at", "decided_at")
    list_filter = ("status", "requested_at", "lesson__subject")
    search_fields = ("participant_name", "participant_identity", "lesson__title")
    readonly_fields = ("id", "participant_identity", "requested_at", "decided_at")
    date_hierarchy = "requested_at"
    list_per_page = 30


@admin.register(LessonRecording)
class LessonRecordingAdmin(admin.ModelAdmin):
    list_display = ("lesson", "status", "is_enabled", "duration_seconds", "file_size_bytes", "created_at")
    list_filter = ("status", "is_enabled", "created_at")
    search_fields = ("lesson__title", "lesson__topic", "lesson__subtopic", "object_key")
    readonly_fields = ("egress_id", "object_key", "created_at", "completed_at")


@admin.register(LibraryBook)
class LibraryBookAdmin(admin.ModelAdmin):
    list_display = ("title", "author", "teacher", "subject", "content_type", "file_size", "is_active", "created_at")
    list_filter = ("is_active", "content_type", "subject", "created_at")
    search_fields = ("title", "author", "description", "teacher__email", "original_name")
    readonly_fields = ("created_at", "file_size", "content_type", "original_name")
    list_per_page = 30


@admin.register(ClassroomFeedback)
class ClassroomFeedbackAdmin(admin.ModelAdmin):
    list_display = ("kind", "user", "lesson", "page", "created_at")
    list_filter = ("kind", "created_at")
    search_fields = ("message", "user__email", "page")
    readonly_fields = ("user", "lesson", "kind", "message", "page", "created_at")
    date_hierarchy = "created_at"
    list_per_page = 30
