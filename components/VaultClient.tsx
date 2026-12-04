"use client";

// Student's Mistake Vault (Step 6). Cards are grouped by subject -> chapter,
// ordered per lib/chapters.ts. "Got it" / "Still unsure" toggles PATCH
// /api/vault/[id] with optimistic updates (revert on failure).

import { useState } from "react";
import { CHAPTERS, FORMS, SUBJECTS } from "@/lib/chapters";
import type { Form, Subject } from "@/lib/chapters";

export interface VaultCard {
  id: string;
  room_id: string | null;
  subject: string;
  chapter: string;
  mistake_type: string | null;
  image_url: string;
  signedImageUrl: string | null;
  note: string;
  status: string;
  created_at: string;
}

/** Full chapter order for a subject: Form 4 chapters, then Form 5, then any
 *  non-matching chapter name (from a renamed room chapter) at the end. */
function chapterOrder(subject: string): string[] {
  const subjectChapters = CHAPTERS[subject as Subject];
  if (!subjectChapters) return [];
  return FORMS.flatMap((form) => subjectChapters[form as Form] ?? []);
}

/** Group cards by subject -> chapter with the strict ordering rules. */
function groupCards(cards: VaultCard[]): { subject: string; chapters: { chapter: string; cards: VaultCard[] }[] }[] {
  const bySubject = new Map<string, Map<string, VaultCard[]>>();
  for (const card of cards) {
    let chapters = bySubject.get(card.subject);
    if (!chapters) {
      chapters = new Map<string, VaultCard[]>();
      bySubject.set(card.subject, chapters);
    }
    let list = chapters.get(card.chapter);
    if (!list) {
      list = [];
      chapters.set(card.chapter, list);
    }
    list.push(card);
  }

  // Subject order: Biology, Chemistry, Physics, then any unexpected subject.
  const orderedSubjects = [
    ...SUBJECTS.filter((s) => bySubject.has(s)).map((s) => s as string),
    ...[...bySubject.keys()].filter((s) => !(SUBJECTS as readonly string[]).includes(s)),
  ];

  return orderedSubjects.map((subject) => {
    const chapters = bySubject.get(subject)!;
    const order = chapterOrder(subject);
    const known = order.filter((c) => chapters.has(c));
    const unknown = [...chapters.keys()].filter((c) => !order.includes(c));
    return {
      subject,
      chapters: [...known, ...unknown].map((chapter) => ({
        chapter,
        cards: chapters.get(chapter)!,
      })),
    };
  });
}

const MISTAKE_TYPE_LABEL: Record<string, string> = {
  missing_keyword: "Missing keyword",
  calculation_error: "Calculation error",
  wrong_unit: "Wrong unit",
  concept_error: "Concept error",
  other: "Other",
};

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export default function VaultClient({
  initialCards,
}: {
  initialCards: VaultCard[];
}) {
  const [cards, setCards] = useState<VaultCard[]>(initialCards);
  const [openSubject, setOpenSubject] = useState<string | null>(null);
  const [openChapter, setOpenChapter] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());

  const groups = groupCards(cards);

  async function toggleStatus(card: VaultCard, status: "got_it" | "still_unsure") {
    if (card.status === status || pendingIds.has(card.id)) return;
    setError(null);
    // Optimistic update.
    setCards((prev) =>
      prev.map((c) => (c.id === card.id ? { ...c, status } : c))
    );
    setPendingIds((prev) => new Set(prev).add(card.id));
    try {
      const res = await fetch(`/api/vault/${card.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) {
        // Revert.
        setCards((prev) =>
          prev.map((c) =>
            c.id === card.id ? { ...c, status: card.status } : c
          )
        );
        let detail = `Request failed (${res.status})`;
        try {
          const body = await res.json();
          if (body?.error) detail = body.error;
        } catch {
          // keep default detail
        }
        setError(detail);
      }
    } catch {
      setCards((prev) =>
        prev.map((c) => (c.id === card.id ? { ...c, status: card.status } : c))
      );
      setError("Could not update the card. Please try again.");
    } finally {
      setPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(card.id);
        return next;
      });
    }
  }

  // ---------- Chapter cards view ----------
  const openGroup = groups.find((g) => g.subject === openSubject);
  const openChapterData = openGroup?.chapters.find(
    (c) => c.chapter === openChapter
  );

  if (openGroup && openChapterData) {
    return (
      <div>
        <button
          type="button"
          className="mb-3 border border-gray-400 bg-white px-2 py-1 text-sm"
          onClick={() => {
            setOpenChapter(null);
            setOpenSubject(null);
          }}
        >
          ← Back to chapters
        </button>
        <h2 className="mb-1 text-lg font-bold">
          {openGroup.subject} · {openChapterData.chapter}
        </h2>
        <p className="mb-3 text-sm text-gray-600">
          {openChapterData.cards.length} card
          {openChapterData.cards.length === 1 ? "" : "s"}
        </p>
        {error && (
          <p className="mb-3 border border-red-500 bg-red-50 px-2 py-1 text-sm text-red-700">
            {error}
          </p>
        )}
        <ul className="flex flex-col gap-3">
          {openChapterData.cards.map((card) => (
            <li
              key={card.id}
              className="border border-gray-300 bg-white p-2"
            >
              {card.signedImageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={card.signedImageUrl}
                  alt="Saved step"
                  className="mb-2 max-h-64 w-auto max-w-full border border-gray-200"
                />
              ) : (
                <p className="mb-2 border border-gray-200 bg-gray-50 px-2 py-4 text-center text-xs text-gray-500">
                  Image unavailable (link expired — refresh the page).
                </p>
              )}
              <p className="whitespace-pre-wrap text-sm">{card.note}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-gray-600">
                {card.mistake_type && (
                  <span className="border border-gray-400 bg-gray-100 px-1.5 py-0.5">
                    {MISTAKE_TYPE_LABEL[card.mistake_type] ?? card.mistake_type}
                  </span>
                )}
                <span>{formatDate(card.created_at)}</span>
              </div>
              <div className="mt-2 flex gap-1.5">
                <button
                  type="button"
                  disabled={card.status === "got_it" || pendingIds.has(card.id)}
                  className={`border px-2 py-0.5 text-xs ${
                    card.status === "got_it"
                      ? "border-green-700 bg-green-600 text-white"
                      : "border-green-700 bg-white text-green-700"
                  } disabled:cursor-default`}
                  onClick={() => void toggleStatus(card, "got_it")}
                >
                  {card.status === "got_it" ? "Got it ✓" : "Got it"}
                </button>
                <button
                  type="button"
                  disabled={card.status === "still_unsure" || pendingIds.has(card.id)}
                  className={`border px-2 py-0.5 text-xs ${
                    card.status === "still_unsure"
                      ? "border-amber-600 bg-amber-500 text-white"
                      : "border-amber-600 bg-white text-amber-700"
                  } disabled:cursor-default`}
                  onClick={() => void toggleStatus(card, "still_unsure")}
                >
                  {card.status === "still_unsure" ? "Still unsure ?" : "Still unsure"}
                </button>
              </div>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  // ---------- Subject -> chapter list ----------
  if (cards.length === 0) {
    return <p className="text-sm text-gray-600">No saved mistakes yet.</p>;
  }

  return (
    <div>
      {error && (
        <p className="mb-3 border border-red-500 bg-red-50 px-2 py-1 text-sm text-red-700">
          {error}
        </p>
      )}
      {groups.map((group) => (
        <section key={group.subject} className="mb-4">
          <h2 className="mb-1 text-lg font-bold">{group.subject}</h2>
          <ul className="flex flex-col">
            {group.chapters.map(({ chapter, cards: chapterCards }) => {
              const stillUnsure = chapterCards.filter(
                (c) => c.status === "still_unsure"
              ).length;
              return (
                <li key={chapter}>
                  <button
                    type="button"
                    className="flex w-full items-center justify-between border border-gray-300 bg-white px-2 py-2 text-left text-sm"
                    onClick={() => {
                      setOpenSubject(group.subject);
                      setOpenChapter(chapter);
                      setError(null);
                    }}
                  >
                    <span>{chapter}</span>
                    <span className="text-xs text-gray-600">
                      {chapterCards.length} card
                      {chapterCards.length === 1 ? "" : "s"}
                      {stillUnsure > 0 && ` · ${stillUnsure} still unsure`}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
