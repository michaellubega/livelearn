import os

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")

from django.core.management import call_command
from django.db import connection
from django.core.wsgi import get_wsgi_application

# Render's configured Docker command launches Gunicorn directly, so the image
# entrypoint is not executed. Build and apply the app migrations before the
# API starts accepting requests.
def initialise_database():
    lock_acquired = False
    try:
        if connection.vendor == "postgresql":
            with connection.cursor() as cursor:
                cursor.execute("SELECT pg_advisory_lock(918273645)")
            lock_acquired = True

        call_command(
            "makemigrations",
            "accounts",
            "lecturers",
            "classrooms",
            interactive=False,
            verbosity=1,
        )
        call_command("migrate", interactive=False, verbosity=1)

        # Existing Render databases may have classrooms tables created by
        # syncdb before this model change. Ensure General Meeting columns
        # exist before startup commands query LiveLesson.
        if connection.vendor == "postgresql":
            with connection.cursor() as cursor:
                cursor.execute(
                    "ALTER TABLE classrooms_livelesson "
                    "ADD COLUMN IF NOT EXISTS is_general_meeting "
                    "boolean NOT NULL DEFAULT FALSE"
                )
                cursor.execute(
                    "ALTER TABLE classrooms_livelesson "
                    "ALTER COLUMN subject_id DROP NOT NULL"
                )

        # This app's existing production tables predate formal migrations.
        # Ensure newly introduced moderation tables are created even when
        # makemigrations reports no migration-state changes in the deployed image.
        from apps.classrooms.models import (
            WaitingRoomEntry,
            ClassroomMessage,
            LessonRecording,
        )
        existing_tables = set(connection.introspection.table_names())
        for model in (WaitingRoomEntry, ClassroomMessage, LessonRecording):
            if model._meta.db_table not in existing_tables:
                print(f"Creating missing production table: {model._meta.db_table}", flush=True)
                with connection.schema_editor() as schema_editor:
                    schema_editor.create_model(model)
                existing_tables.add(model._meta.db_table)
            else:
                print(f"Production table already exists: {model._meta.db_table}", flush=True)

        # Verify the recording table explicitly before Gunicorn starts serving requests.
        if LessonRecording._meta.db_table not in set(connection.introspection.table_names()):
            raise RuntimeError(
                f"Required recording table {LessonRecording._meta.db_table} was not created."
            )

        # Remove the retired public orientation lesson from existing databases.
        # This is deliberately targeted so ordinary lessons and General Meetings remain untouched.
        from django.db.models import Q
        from apps.classrooms.models import LiveLesson, Subject
        LiveLesson.objects.filter(
            Q(title__iexact="The Science Hub — Free Orientation Meeting")
            | Q(subject__code__iexact="science-hub-orientation")
        ).update(is_public=False, status=LiveLesson.Status.CANCELLED)
        Subject.objects.filter(code__iexact="science-hub-orientation").update(is_active=False)

        # Provide the initial subject catalogue so teachers can immediately
        # choose from active subjects. Admins can add, edit, or deactivate these.
        initial_subjects = (
            ("Mathematics", "mathematics", "Mathematics classes and discussions"),
            ("Submath", "submath", "Submath classes and discussions"),
            ("Chemistry", "chemistry", "Chemistry classes and discussions"),
            ("Biology", "biology", "Biology classes and discussions"),
            ("Physics", "physics", "Physics classes and discussions"),
        )
        for name, code, description in initial_subjects:
            Subject.objects.get_or_create(
                code=code,
                defaults={
                    "name": name,
                    "description": description,
                    "is_active": True,
                },
            )

        if os.environ.get("SCIENCE_HUB_PROVISION_TEST_USERS") == "1":
            call_command("provision_science_hub_test_users", verbosity=1)
    finally:
        if lock_acquired:
            with connection.cursor() as cursor:
                cursor.execute("SELECT pg_advisory_unlock(918273645)")

application = get_wsgi_application()
initialise_database()
