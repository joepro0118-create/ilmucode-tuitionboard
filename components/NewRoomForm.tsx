"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { SUBJECTS, FORMS, getChapters } from "@/lib/chapters";
import SelectField from "@/components/SelectField";

export default function NewRoomForm() {
  const router = useRouter();
  const [subject, setSubject] = useState<string>("Chemistry");
  const [form, setForm] = useState<number>(FORMS[0]);
  const [chapter, setChapter] = useState<string>(
    () => getChapters("Chemistry", FORMS[0])[0] ?? ""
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
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      <SelectField
        label="Subject"
        value={subject}
        options={SUBJECTS.map((s) => ({ value: s, label: s }))}
        onChange={handleSubjectChange}
      />
      <SelectField
        label="Form"
        value={String(form)}
        options={FORMS.map((f) => ({ value: String(f), label: `Form ${f}` }))}
        onChange={(v) => handleFormChange(Number(v))}
      />
      <SelectField
        label="Chapter"
        value={chapter}
        placeholder="Select a chapter"
        options={chapters.map((c) => ({ value: c, label: c }))}
        onChange={setChapter}
      />
      {error && (
        <p className="rounded-xl border border-[#E08A7A] bg-[#FDECE8] px-3 py-2 text-xs font-medium text-[#A63320]">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={submitting}
        className="btn btn-primary mt-1 w-full py-2.5"
      >
        {submitting ? "Creating..." : "New room"}
      </button>
    </form>
  );
}
