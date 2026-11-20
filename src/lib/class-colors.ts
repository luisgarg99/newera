/**
 * One color per character class, used to tell players apart on the map.
 * Requested: Guardabosques green, Archimago blue, Clérigo yellow, Berserker
 * red, Pícaro orange, Nigromante purple, Caído pink. The rest are chosen to
 * stay distinguishable on the dark background.
 */
export const CLASS_COLORS: Record<number, string> = {
  17: "#4ade80", // Guardabosques — verde
  15: "#60a5fa", // Archimago — azul
  9: "#facc15", // Clérigo — amarillo
  11: "#ef4444", // Berserker — rojo
  16: "#fb923c", // Pícaro — naranja
  14: "#a855f7", // Nigromante — morado
  12: "#f472b6", // Caído — rosado
  13: "#22d3ee", // Santo — cian
  10: "#e5e7eb", // Paladín — plateado
  7: "#c8955c", // Explorador — bronce
  6: "#2dd4bf", // Mago — turquesa
  8: "#94a3b8", // Guerrero — acero
  5: "#a3e635", // Sanador — lima
  4: "#84cc16", // Arquero — oliva
  3: "#fca5a5", // Luchador — rojo claro
  2: "#c4b5fd", // Místico — lavanda
  1: "#9ca3af", // Recluta — gris
  0: "#6b7280", // Sin clase — gris oscuro
};

export const classColor = (classId: number) => CLASS_COLORS[classId] ?? "#9ca3af";
