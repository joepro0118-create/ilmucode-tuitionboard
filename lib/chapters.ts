// Seeded SPM (KSSM) chapters for Biology, Chemistry and Physics.
// Chapter names are stored verbatim in the `rooms` and `vault_cards` tables,
// so the student's Vault groups cards under the same chapter as the room.
// Items with a trailing VERIFY comment still need their exact KSSM wording
// checked against the official syllabus.

export const SUBJECTS = ["Biology", "Chemistry", "Physics"] as const;
export type Subject = (typeof SUBJECTS)[number];

export const FORMS = [4, 5] as const;
export type Form = (typeof FORMS)[number];

export const CHAPTERS: Record<Subject, Record<Form, readonly string[]>> = {
  Biology: {
    4: [
      "Introduction to Biology and Laboratory Rules",
      "Cell Biology and Organisation",
      "Movement of Substances Across the Plasma Membrane",
      "Chemical Composition in a Cell",
      "Metabolism and Enzymes",
      "Cell Division",
      "Cellular Respiration", // VERIFY
      "Respiration in Humans and Animals", // VERIFY
      "Nutrition and the Human Digestive System",
      "Transportation in Humans and Animals",
      "Immunity in Humans", // VERIFY
      "Coordination and Response in Humans",
      "Homeostasis and the Human Urinary System", // VERIFY
      "Support, Movement and Growth", // VERIFY
      "Reproduction, Development and Growth in Humans and Animals",
    ],
    5: [
      "Plant Tissue Organisation and Growth",
      "Structure and Leaf Function",
      "Nutrition in Plants",
      "Transportation in Plants",
      "Response in Plants",
      "Sexual Reproduction in Flowering Plants",
      "Adaptation of Plants to Different Habitats",
      "Biodiversity",
      "Ecosystem",
      "Environmental Sustainability",
      "Inheritance",
      "Variation",
      "Genetic Technology",
    ],
  },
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
  Physics: {
    4: [
      "Measurement",
      "Force and Motion I",
      "Gravitation",
      "Heat",
      "Waves",
      "Light and Optics",
    ],
    5: [
      "Force and Motion II",
      "Pressure",
      "Electricity",
      "Electromagnetism",
      "Electronics",
      "Nuclear Physics",
      "Quantum Physics",
    ],
  },
};

export function getChapters(subject: string, form: number): readonly string[] {
  const subjectChapters = CHAPTERS[subject as Subject];
  if (!subjectChapters) return [];
  return subjectChapters[form as Form] ?? [];
}
