"use client";

// Student's Mistake Vault (Step 6, restyled to match the warm cream/terracotta
// design). Cards are grouped by subject -> chapter, ordered per lib/chapters.ts.
// "Got it" / "Still unsure" toggles PATCH /api/vault/[id] with optimistic
// updates (revert on failure).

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

/** Infer Form 4 or Form 5 for a chapter name from lib/chapters.ts. */
function chapterForm(subject: string, chapter: string): number | null {
  const subjectChapters = CHAPTERS[subject as Subject];
  if (!subjectChapters) return null;
  for (const form of FORMS) {
    if ((subjectChapters[form as Form] ?? []).includes(chapter)) {
      return form;
    }
  }
  return null;
}

/** Group cards by subject -> chapter with the strict ordering rules. */
function groupCards(
  cards: VaultCard[]
): { subject: string; chapters: { chapter: string; cards: VaultCard[] }[] }[] {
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

  // Always include Biology, Chemistry, Physics tabs, plus any unexpected subject.
  const orderedSubjects = [
    ...SUBJECTS.map((s) => s as string),
    ...[...bySubject.keys()].filter(
      (s) => !(SUBJECTS as readonly string[]).includes(s)
    ),
  ];

  return orderedSubjects.map((subject) => {
    const chapters = bySubject.get(subject);
    if (!chapters) return { subject, chapters: [] };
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
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export default function VaultClient({
  initialCards,
}: {
  initialCards: VaultCard[];
}) {
  const [cards, setCards] = useState<VaultCard[]>(initialCards);
  const groups = groupCards(cards);

  // Default to the first subject that has cards (or Chemistry if none yet).
  const [selectedSubject, setSelectedSubject] = useState<string>(() => {
    const withCards = groups.find((g) => g.chapters.length > 0);
    return withCards?.subject ?? "Chemistry";
  });
  const [selectedChapterBySubject, setSelectedChapterBySubject] = useState<
    Record<string, string>
  >({});
  const [error, setError] = useState<string | null>(null);
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());

  const activeGroup =
    groups.find((g) => g.subject === selectedSubject) ?? groups[0];
  const activeChapters = activeGroup?.chapters ?? [];
  const selectedChapterName =
    selectedChapterBySubject[activeGroup.subject] &&
    activeChapters.some(
      (c) => c.chapter === selectedChapterBySubject[activeGroup.subject]
    )
      ? selectedChapterBySubject[activeGroup.subject]
      : activeChapters[0]?.chapter ?? null;
  const activeChapterData =
    activeChapters.find((c) => c.chapter === selectedChapterName) ?? null;

  async function toggleStatus(
    card: VaultCard,
    status: "got_it" | "still_unsure"
  ) {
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
        prev.map((c) =>
          c.id === card.id ? { ...c, status: card.status } : c
        )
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

  return (
    <div>
      {/* Subject pill tabs */}
      <div className="mb-6 inline-flex items-center gap-1 rounded-full bg-[#EFE7DD]/85 p-1.5">
        {groups.map((group) => {
          const active = group.subject === activeGroup.subject;
          return (
            <button
              key={group.subject}
              type="button"
              onClick={() => {
                setSelectedSubject(group.subject);
                setError(null);
              }}
              className={`rounded-full px-4 py-1.5 text-sm font-bold transition-all ${
                active
                  ? "bg-[#FFFDF9] text-[#2D241E] shadow-xs"
                  : "text-[#6E5C4D] hover:text-[#2D241E]"
              }`}
            >
              {group.subject}
            </button>
          );
        })}
      </div>

      {error && (
        <div className="mb-5 rounded-xl border border-[#E08A7A] bg-[#FDECE8] px-4 py-2.5 text-sm font-medium text-[#A63320]">
          {error}
        </div>
      )}

      {activeChapters.length === 0 ? (
        <div className="rounded-2xl border border-[#EADFD3] bg-[#FFFDF9] p-8 text-center shadow-[0_4px_20px_rgba(100,70,45,0.05)]">
          <p className="text-base font-bold text-[#2D241E]">
            No saved mistakes in {activeGroup.subject} yet
          </p>
          <p className="mt-1 text-sm text-[#7C6D60]">
            When your tutor saves a step to your Mistake Vault, it will appear
            here organised by chapter.
          </p>
        </div>
      ) : (
        <>
          {/* Chapter selector cards */}
          <div className="mb-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {activeChapters.map(({ chapter, cards: chapterCards }) => {
              const selected = chapter === activeChapterData?.chapter;
              const stillUnsure = chapterCards.filter(
                (c) => c.status === "still_unsure"
              ).length;
              const form = chapterForm(activeGroup.subject, chapter);
              return (
                <button
                  key={chapter}
                  type="button"
                  onClick={() => {
                    setSelectedChapterBySubject((prev) => ({
                      ...prev,
                      [activeGroup.subject]: chapter,
                    }));
                    setError(null);
                  }}
                  className={`flex flex-col items-start rounded-2xl bg-[#FFFDF9] p-5 text-left transition-all ${
                    selected
                      ? "border-2 border-[#B5532F] shadow-[0_6px_24px_rgba(181,83,47,0.10)]"
                      : "border border-[#EADFD3] shadow-[0_4px_20px_rgba(100,70,45,0.05)] hover:border-[#D7C5B3]"
                  }`}
                >
                  <span className="text-base font-extrabold text-[#2D241E]">
                    {chapter}
                  </span>
                  <span className="mt-1 text-xs font-medium text-[#7C6D60]">
                    {form ? `Form ${form} · ` : ""}
                    {chapterCards.length} card
                    {chapterCards.length === 1 ? "" : "s"}
                  </span>
                  <span
                    className={`mt-3.5 inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-bold ${
                      stillUnsure > 0
                        ? "bg-[#EFE7DD] text-[#6E5C4D]"
                        : "bg-[#E5F2E8] text-[#2F6842]"
                    }`}
                  >
                    {stillUnsure > 0
                      ? `${stillUnsure} still unsure`
                      : "All got it"}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Active chapter mistake cards */}
          {activeChapterData && (
            <section>
              <h2 className="mb-4 text-xl font-extrabold text-[#2D241E]">
                {activeChapterData.chapter}
              </h2>
              <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                {activeChapterData.cards.map((card) => {
                  const isGotIt = card.status === "got_it";
                  const isUnsure = card.status === "still_unsure";
                  const isPending = pendingIds.has(card.id);
                  return (
                    <article
                      key={card.id}
                      className="flex flex-col rounded-2xl border border-[#EADFD3] bg-[#FFFDF9] p-5 shadow-[0_4px_20px_rgba(100,70,45,0.06)]"
                    >
                      {/* Handwriting crop */}
                      <div className="mb-4 flex min-h-[140px] items-center justify-center overflow-hidden rounded-xl border border-[#EADFD3] bg-white p-3">
                        {card.signedImageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={card.signedImageUrl}
                            alt="Saved step"
                            className="max-h-48 w-auto max-w-full object-contain"
                          />
                        ) : (
                          <p className="text-center text-xs text-[#8A7766]">
                            Image unavailable (link expired — refresh the page).
                          </p>
                        )}
                      </div>

                      {/* Tutor note */}
                      <p className="mb-4 flex-1 whitespace-pre-wrap text-sm leading-relaxed text-[#3D3129]">
                        {card.note}
                      </p>

                      {/* Footer: mistake tag + date on left, Got it / Still unsure on right */}
                      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          {card.mistake_type && (
                            <span className="rounded-full bg-[#FBE4DF] px-2.5 py-0.5 font-bold text-[#B03A24]">
                              {MISTAKE_TYPE_LABEL[card.mistake_type] ??
                                card.mistake_type}
                            </span>
                          )}
                          <span className="font-medium text-[#8A7766]">
                            {formatDate(card.created_at)}
                          </span>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isGotIt || isPending}
                            onClick={() => void toggleStatus(card, "got_it")}
                            className={`rounded-xl border px-3.5 py-1.5 text-xs font-bold transition-colors disabled:cursor-default ${
                              isGotIt
                                ? "border-[#B9D3BE] bg-[#E5F2E8] text-[#2F6842]"
                                : "border-[#E4D6C8] bg-[#FFFDF9] text-[#3D3129] hover:bg-[#F5ECE2]"
                            }`}
                          >
                            Got it
                          </button>
                          <button
                            type="button"
                            disabled={isUnsure || isPending}
                            onClick={() =>
                              void toggleStatus(card, "still_unsure")
                            }
                            className={`rounded-xl border px-3.5 py-1.5 text-xs font-bold transition-colors disabled:cursor-default ${
                              isUnsure
                                ? "border-[#D8CBB9] bg-[#EAE2D7] text-[#3D3129]"
                                : "border-[#E4D6C8] bg-[#FFFDF9] text-[#3D3129] hover:bg-[#F5ECE2]"
                            }`}
                          >
                            Still unsure
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
