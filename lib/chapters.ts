// Seeded SPM Chemistry (KSSM) chapters. Chemistry only for v1.
// Chapter names are stored verbatim in the `rooms` and `vault_cards` tables,
// so the student's Vault groups cards under the same chapter as the room.

export const SUBJECTS = ["Chemistry"] as const;
export type Subject = (typeof SUBJECTS)[number];

export const FORMS = [4, 5] as const;
export type Form = (typeof FORMS)[number];

export const CHAPTERS: Record<Subject, Record<Form, readonly string[]>> = {
  Chemistry: {
    4: [
      "Introduction to Chemistry",
      "Matter and the Atomic Structure",
      "The Mole Concept, Chemical Formulae and Equations",
      "The Periodic Table",
      "Chemical Bonds",
      "Acids, Bases and Salts",
      "Rate of Reaction",
      "Manufactured Substances in Industry",
    ],
    5: [
      "Redox Equilibrium",
      "Carbon Compounds",
      "Thermochemistry",
      "Polymers",
      "Consumer and Industrial Chemistry",
    ],
  },
};

export function getChapters(subject: string, form: number): readonly string[] {
  const subjectChapters = CHAPTERS[subject as Subject];
  if (!subjectChapters) return [];
  return subjectChapters[form as Form] ?? [];
}
