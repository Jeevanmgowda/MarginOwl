import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { api, unwrap } from "./api";
import { resourcesQuery, subjectsQuery } from "./queries";

const NAME = "Sample: Operating Systems";
const FILE = "operating-systems-sample.pdf";

/** Adds the sample subject with its document, or opens the one added before. */
export function useSample() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useMutation({
    mutationFn: async () => {
      const fresh = { staleTime: 0 };
      const [subjects, resources] = await Promise.all([
        queryClient.fetchQuery({ ...subjectsQuery, ...fresh }),
        queryClient.fetchQuery({ ...resourcesQuery, ...fresh }),
      ]);
      const existing = resources.find((r) => r.title === FILE);
      if (existing) return existing.subject_id;
      const file = await fetch(`/sample/${FILE}`);
      if (!file.ok) throw new Error("The sample could not be loaded. Try again.");
      const subject =
        subjects.find((s) => s.name === NAME) ?? (await unwrap(api.POST("/api/v1/subjects", { body: { name: NAME } })));
      const form = new FormData();
      form.set("subject_id", subject.id);
      form.set("file", await file.blob(), FILE);
      await unwrap(api.POST("/api/v1/resources", { body: form as never, bodySerializer: (body) => body }));
      return subject.id;
    },
    onSuccess: (id) => router.push(`/library/${id}`),
  });
}
