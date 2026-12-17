-- دور «المدير التنفيذي» EXECUTIVE (قرار المالك 17 ديسمبر 2026). إضافة قيمة إلى قيد الدور فقط.
DO $$ BEGIN
  ALTER TABLE "users" DROP CONSTRAINT "users_role_check";
  ALTER TABLE "users" ADD CONSTRAINT "users_role_check" CHECK ("role" IN ('SUPER_ADMIN', 'CONFIRMER', 'CONTENT_UPLOADER', 'MANAGER', 'EXECUTIVE', 'POINT_OF_SALE', 'AFFILIATE', 'TEACHER', 'ASSISTANT', 'STUDENT', 'PUBLIC', 'PARENT'));
END $$;
