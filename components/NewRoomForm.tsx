"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { SUBJECTS, FORMS, getChapters } from "@/lib/chapters";

export default function NewRoomForm() {
  const router = useRouter();
  const [subject, setSubject] = useState<string>(SUBJECTS[0]);
  const [form, setForm] = useState<number>(FORMS[0]);
  const [chapter, setChapter] = useState<string>(
    () => getChapters(SUBJECTS[0], FORMS[0])[0] ?? ""
  );
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const chapters = useMemo(() => getChapters(subject, form), [subject, form]);

  /**
   * Keep the selected chapter valid for the new subject/form: keep it when the
   * chapter still exists in the new list, otherwise reset to the first chapter.
   */
  function revalidateChapter(
    nextSubject: string,
    nextForm: number,
    currentChapter: string
  ) {
    const nextChapters = getChapters(nextSubject, nextForm);
    setChapter(
      nextChapters.includes(currentChapter)
        ? currentChapter
        : (nextChapters[0] ?? "")
    );
  }

  function handleSubjectChange(value: string) {
    setSubject(value);
    revalidateChapter(value, form, chapter);
  }

  function handleFormChange(value: number) {
    setForm(value);
    revalidateChapter(subject, value, chapter);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!chapter) {
      setError("Pick a chapter.");
      return;
    }
    setSubmitting(true);
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      setError("You are not logged in.");
      setSubmitting(false);
      return;
    }
    const { data, error: insertError } = await supabase
      .from("rooms")
      .insert({ tutor_id: user.id, subject, form, chapter })
      .select("id")
      .single();
    if (insertError || !data) {
      setError(insertError?.message ?? "Could not create the room.");
      setSubmitting(false);
      return;
    }
    router.push(`/room/${data.id}`);
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-2">
      <label className="flex flex-col gap-1">
        Subject
        <select
          value={subject}
          onChange={(e) => handleSubjectChange(e.target.value)}
          className="border p-2"
        >
          {SUBJECTS.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        Form
        <select
          value={form}
          onChange={(e) => handleFormChange(Number(e.target.value))}
          className="border p-2"
        >
          {FORMS.map((f) => (
            <option key={f} value={f}>
              Form {f}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        Chapter
        <select
          value={chapter}
          onChange={(e) => setChapter(e.target.value)}
          className="border p-2"
        >
          <option value="">Select a chapter</option>
          {chapters.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </label>
      {error && <p className="text-red-600">{error}</p>}
      <button type="submit" disabled={submitting} className="border bg-black p-2 text-white">
        {submitting ? "Creating..." : "New room"}
      </button>
    </form>
  );
}
