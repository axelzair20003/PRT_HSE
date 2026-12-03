// Illustrations des modules (style Oasis : trait bleu + accents rouges), 48 × 48
const A = 'var(--ill-a, #1E4E9C)', B = 'var(--ill-b, #E3262F)';
const g = (c, d) => `<g fill="none" stroke="${c}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${d}</g>`;
const ILL = {
  observation: g(A, '<path d="M4 25s7.5-12 20-12 20 12 20 12-7.5 12-20 12S4 25 4 25z"/><circle cx="24" cy="25" r="7"/><path d="M24 4v4.5M13 7l2.4 3.8M35 7l-2.4 3.8"/>') + g(B, '<path d="M24 18a7 7 0 0 1 7 7"/><circle cx="24" cy="25" r="2.2"/>'),
  inspection: g(A, '<rect x="8" y="8" width="24" height="33" rx="3"/><path d="M15 8V5h10v3M14.5 18h11M14.5 24h7"/>') + g(B, '<circle cx="31" cy="31" r="7.5"/><path d="m36.5 36.5 6 6"/>'),
  incident: g(A, '<path d="M24 5 3 42h42z"/>') + g(B, '<path d="M24 18v12"/>') + `<circle cx="24" cy="35.6" r="1.9" fill="${B}"/>`,
  action: g(A, '<circle cx="24" cy="24" r="18"/><circle cx="24" cy="24" r="11"/>') + g(B, '<path d="m17 24 5 5 10-11"/>'),
  communication: g(A, '<path d="M6 20v8a2 2 0 0 0 2 2h5l15 8V10l-15 8H8a2 2 0 0 0-2 2z"/><path d="M13 30l2.5 9h5L18 30"/>') + g(B, '<path d="M34 18a8 8 0 0 1 0 12M39 13a15 15 0 0 1 0 22"/>'),
  subs: g(A, '<circle cx="17" cy="17" r="6"/><path d="M5 41c1-7.5 6-11.5 12-11.5S28 33.5 29 41"/><path d="M10.5 15a6.5 6.5 0 0 1 13 0"/>') + g(B, '<circle cx="33" cy="19" r="5"/><path d="M31 29.5c6 0 10 4 11.5 11"/><path d="M27.5 17.5a5.5 5.5 0 0 1 11 0"/>'),
  permit: g(A, '<path d="M10 4h18l9 9v30H10z"/><path d="M28 4v9h9M16 20h15M16 26h10"/>') + g(B, '<circle cx="31" cy="35" r="6.5"/><path d="m28.2 35.2 2 2 3.8-4.2"/>'),
  rams: g(A, '<path d="M28 4H9v39h15"/><path d="M28 4l9 9v14M28 4v9h9M15 18h15M15 24h15M15 30h8"/>') + g(B, '<path d="M26 42c2.5-3.5 4.5-5.5 6.5-5.5s1 4 3 4 3-2.5 6-2.5"/>'),
  equipment: g(A, '<rect x="15" y="16" width="16" height="27" rx="4"/><path d="M20 16v-5h6v5M26 11h6l5-3M20 11c-4 0-7 2.5-8 6.5"/>') + g(B, '<path d="M23 39c-3 0-4.5-2-4.5-4 0-2.6 3-3.6 3-6.2 2 1 6 3.2 6 6.7 0 2-1.5 3.5-4.5 3.5z"/>'),
  lifts: g(A, '<path d="M12 44V8"/><path d="M12 8h30M12 8 6 14h6M12 16l8-8M12 24l16-16"/><path d="M5 44h14"/><path d="M36 8v14"/>') + g(B, '<path d="M32 22h8v7h-8z"/><path d="M36 29v3"/><circle cx="36" cy="38" r="5" stroke-dasharray="3 3"/>'),
  hazard: g(A, '<path d="M18 4h12M20 4v12L8.5 37A4 4 0 0 0 12 43h24a4 4 0 0 0 3.5-6L28 16V4"/>') + g(B, '<path d="M12.5 31h23"/><circle cx="21" cy="37" r="1.6"/><circle cx="28" cy="35.5" r="1.1"/>'),
};
export function illus(k, size = 44) {
  return `<svg class="ill" width="${size}" height="${size}" viewBox="0 0 48 48" aria-hidden="true">${ILL[k] || ''}</svg>`;
}
