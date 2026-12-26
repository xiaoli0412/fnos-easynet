// Offline, dependency-free geography presentation helpers.
import {
  WORLD_VIEWBOX, CHINA_VIEWBOX, WORLD_PATH, WORLD_GRATICULE, CHINA_REGIONS,
  WORLD_MARKERS, CHINA_MARKERS,
} from './atlas.js';
import { inferNodeGeo, COUNTRIES, CHINA_PLACES } from './node-geo.js';

export { inferNodeGeo };
const HTML_ESCAPE = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => HTML_ESCAPE[c]);
const FALLBACK_FLAG = '<svg class="flag-fallback" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c3 3.2 3 13 0 16M12 4c-3 3.2-3 13 0 16"/></svg>';

export function flagMarkup(code, { size = 'md', label = '' } = {}) {
  const normalized = String(code || '').toUpperCase() === 'UK' ? 'GB' : String(code || '').toUpperCase();
  const known = /^[A-Z]{2}$/.test(normalized) && Object.hasOwn(COUNTRIES, normalized);
  if (!known) return `<span class="flag-chip flag-${size} flag-unknown" role="img" aria-label="${esc(label || '地区未知')}">${FALLBACK_FLAG}</span>`;
  return `<span class="flag-chip flag-${size}" role="img" aria-label="${esc(label || COUNTRIES[normalized].name)}"><img src="/assets/flags/${normalized.toLowerCase()}.svg" alt="" width="24" height="18" decoding="async"></span>`;
}

export function nodeGeo(node) {
  if (!node) return null;
  if (node.geo && typeof node.geo === 'object') return node.geo;
  return inferNodeGeo(node.name || '');
}

function cityKeyFor(name) {
  const lower = String(name || '').toLowerCase();
  for (const place of Object.values(CHINA_PLACES)) {
    if (place.name === name || place.aliases.some((a) => lower.includes(a))) return `cn-${place.key}`;
  }
  return null;
}

/**
 * Pure SVG map view. Coordinates reflect node names or the latest IP lookup,
 * never a physical GPS claim. All boundaries are bundled locally.
 */
export function renderMap({ mode = 'world', nodes = [], selectedName = '', ip = null, label = '' } = {}) {
  const china = mode === 'china';
  const projectionMarkers = china ? CHINA_MARKERS : WORLD_MARKERS;
  const counts = new Map();
  for (const node of nodes) {
    const geo = nodeGeo(node);
    if (!geo) continue;
    let key = china ? (geo.code === 'CN' ? geo.key : ['HK', 'MO', 'TW'].includes(geo.code) ? geo.code : null) : (geo.code === 'CN' ? 'CN' : geo.code);
    if (!key || !projectionMarkers[key]) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  let chosen = null;
  const focusNode = nodes.find((n) => n.name === selectedName);
  const geoFocus = focusNode ? nodeGeo(focusNode) : null;
  if (geoFocus) {
    let key = china ? (geoFocus.code === 'CN' ? geoFocus.key : ['HK', 'MO', 'TW'].includes(geoFocus.code) ? geoFocus.code : null) : geoFocus.code;
    if (key && projectionMarkers[key]) chosen = { key, pos: projectionMarkers[key], label: geoFocus.place || geoFocus.name };
  }
  if (!chosen && ip?.country?.code) {
    const code = ip.country.code.toUpperCase();
    let key = china ? (code === 'CN' ? cityKeyFor(ip.city) : ['HK', 'MO', 'TW'].includes(code) ? code : null) : (code === 'CN' ? 'CN' : code);
    if (key && projectionMarkers[key]) chosen = { key, pos: projectionMarkers[key], label: ip.city || ip.country.name };
  }
  const aria = label || (china ? '中国区域与当前出口位置' : '全球节点与当前出口位置');
  const dim = china ? CHINA_REGIONS.map((r) => `<path class="geo-region" d="${r.d}"><title>${esc(r.name)}</title></path>`).join('') : `<g class="geo-world"><path class="geo-land" d="${WORLD_PATH}"/><path class="geo-grat" d="${WORLD_GRATICULE}"/></g>`;
  const points = [];
  for (const [key, count] of counts.entries()) {
    if (chosen?.key === key) continue;
    const pos = projectionMarkers[key];
    const info = COUNTRIES[key === 'cn' ? 'CN' : key] || null;
    const title = `${info?.name || key} · ${count} 个节点`;
    points.push(`<g class="geo-point" transform="translate(${pos[0]} ${pos[1]})" data-map-key="${esc(key)}"><circle class="geo-point-halo" r="${Math.min(12, 5 + Math.sqrt(count) * 1.6)}"/><circle class="geo-point-core" r="2.7"/><title>${esc(title)}</title></g>`);
  }
  let selectedMark = '';
  if (chosen) {
    const [x, y] = chosen.pos;
    selectedMark = `<g class="geo-target" transform="translate(${x} ${y})" data-map-key="${esc(chosen.key)}"><circle class="geo-target-ring" r="13"/><circle class="geo-target-orbit" r="20"/><circle class="geo-target-core" r="4.2"/><path class="geo-target-cross" d="M0-27V-17M0 17V27M-27 0h10M17 0h10"/><title>${esc(`当前出口 · ${chosen.label || chosen.key}`)}</title></g>`;
  }
  return `<div class="geo-map ${china ? 'is-china' : 'is-world'}" data-map-mode="${china ? 'china' : 'world'}"><svg class="geo-svg" viewBox="${china ? CHINA_VIEWBOX : WORLD_VIEWBOX}" role="img" aria-label="${esc(aria)}" preserveAspectRatio="xMidYMid meet">${dim}${points.join('')}${selectedMark}</svg></div>`;
}
