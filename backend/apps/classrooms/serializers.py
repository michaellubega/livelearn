from rest_framework import serializers
from .models import Subject, LiveLesson, LibraryBook

class SubjectSerializer(serializers.ModelSerializer):
    assigned_teacher = serializers.SerializerMethodField()
    class Meta:
        model = Subject
        fields = ("id", "name", "code", "level", "description", "assigned_teacher")
    def get_assigned_teacher(self, obj):
        assignment = getattr(obj, "teaching_assignment", None)
        if not assignment:
            return None
        return {"id": str(assignment.lecturer_id), "name": assignment.lecturer.get_full_name() or assignment.lecturer.email}

class LiveLessonSerializer(serializers.ModelSerializer):
    subject_name = serializers.CharField(source="subject.name", read_only=True, allow_null=True)
    teacher_name = serializers.SerializerMethodField()
    ends_at = serializers.DateTimeField(read_only=True)
    class Meta:
        model = LiveLesson
        fields = ("id", "subject", "subject_name", "is_general_meeting", "teacher", "teacher_name", "title", "description", "topic", "subtopic", "starts_at", "duration_minutes", "ends_at", "status", "is_public", "is_free")
        read_only_fields = ("teacher", "status", "is_public")
    def get_teacher_name(self, obj):
        return (obj.teacher.get_full_name() or obj.teacher.email) if obj.teacher_id else "Science Hub Host"


class LibraryBookSerializer(serializers.ModelSerializer):
    subject_name = serializers.CharField(source="subject.name", read_only=True, allow_null=True)
    teacher_name = serializers.SerializerMethodField()

    class Meta:
        model = LibraryBook
        fields = (
            "id", "title", "author", "description", "subject", "subject_name",
            "teacher_name", "original_name", "content_type", "file_size", "created_at",
        )

    def get_teacher_name(self, obj):
        return (obj.teacher.get_full_name() or obj.teacher.email) if obj.teacher_id else "Teacher"
