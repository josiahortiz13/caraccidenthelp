// Per-area landing page scaffolding (English + Spanish), behind AREA_PAGES_ENABLED. Off unless "true".
// Pages are rendered from the AREAS list below: plain information plus the existing phone number and the
// existing /start flow. No lead form, no reviews, no results, no attorney claims, no crash data.
const PHONE = '+13468601929';
const PHONE_FMT = '(346) 860-1929';

// Starter list. Add areas here; copy must stay factual and general.
const AREAS = [
  { slug: 'katy-freeway', en: 'Katy Freeway (I-10) corridor', es: 'corredor de la autopista Katy (I-10)' },
  { slug: 'gulf-freeway', en: 'Gulf Freeway (I-45) corridor', es: 'corredor de la autopista del Golfo (I-45)' },
];

const COPY = {
  en: {
    lang: 'en', h1: (a) => `Car accident help near the ${a}`,
    p: 'If you were in a crash in this part of Houston, here are general first steps. This page is information, not legal advice.',
    steps: ['Get to safety and call 911 if anyone is hurt.', 'Exchange information and take photos of the scene.', 'Get medical care, even if you feel fine.', 'Be careful what you say to insurance adjusters before you understand your options.'],
    cta: 'Questions about your situation? Call', start: 'Or start here', startHref: '/start',
    disc: 'CrashHelp TX is a referral service, not a law firm. Nothing here is legal advice or a promise of any result.', alt: 'Español',
  },
  es: {
    lang: 'es', h1: (a) => `Ayuda tras un accidente de auto cerca del ${a}`,
    p: 'Si tuvo un choque en esta parte de Houston, estos son pasos generales. Esta página es información, no asesoría legal.',
    steps: ['Póngase a salvo y llame al 911 si alguien está herido.', 'Intercambie información y tome fotos de la escena.', 'Reciba atención médica, aunque se sienta bien.', 'Tenga cuidado con lo que dice a los ajustadores de seguros antes de conocer sus opciones.'],
    cta: '¿Preguntas sobre su situación? Llame al', start: 'O comience aquí', startHref: '/start',
    disc: 'CrashHelp TX es un servicio de referencia, no un bufete de abogados. Nada aquí es asesoría legal ni garantía de ningún resultado.', alt: 'English',
  },
};

function enabled() { return String(process.env.AREA_PAGES_ENABLED || '').toLowerCase() === 'true'; }
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);
const find = (slug) => AREAS.find((a) => a.slug === slug) || null;

function render(slug, lang) {
  const area = find(slug);
  if (!area) return null;
  const l = lang === 'es' ? 'es' : 'en';
  const c = COPY[l];
  const other = l === 'es' ? 'en' : 'es';
  const name = area[l];
  return `<!doctype html><html lang="${c.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(c.h1(name))} | CrashHelp TX</title><meta name="robots" content="noindex"></head><body>
<main><h1>${esc(c.h1(name))}</h1><p>${esc(c.p)}</p><ol>${c.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
<p>${esc(c.cta)} <a href="tel:${PHONE}">${PHONE_FMT}</a>. <a href="${c.startHref}">${esc(c.start)}</a>.</p>
<p><a href="/api/area?slug=${encodeURIComponent(slug)}&amp;lang=${other}">${esc(c.alt)}</a></p>
<p><small>${esc(c.disc)}</small></p></main></body></html>`;
}

module.exports = { AREAS, enabled, find, render };
