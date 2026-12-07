import { apiHandler } from "@/server/http/handler";
import { requireUuid } from "@/server/http/params";
import { getCourse } from "@/server/services/course-service";

export const GET = apiHandler({ route: "/api/courses/:id", auth: "student" }, async (ctx) =>
  getCourse(requireUuid(ctx.params.id, "科目")),
);
