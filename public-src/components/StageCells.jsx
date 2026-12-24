import { useLayoutEffect, useRef } from 'preact/hooks';
import { dmxSig } from '../state.js';
import { colorToCss, fixtureCellLights, fixtureOutputColor, meanLight } from '../utils.js';
import { cellSize, pxOf } from '../stage-geometry.js';

/**
 * The parts of a stage plot that change with every DMX frame: the cells of its
 * bars and panels, and the glow of each lamp.
 *
 * Each reads the DMX feed itself, so a frame wakes these and not the plot
 * around them. And the cells are one canvas rather than an element each: a
 * 64 × 32 panel is 2,048 of them, and restyling that many 25 times a second
 * was most of what the page did.
 */

const DARK = '#222';

/** `preview` is the rehearsal's lights, one per unit of the rig, instead of the feed. */
export function StageCells({ fixtures, rig, stateOf, connected, preview = null }) {
  const dmx = preview || !connected || !rig.hasPixels ? null : dmxSig.value;
  const canvas = useRef(null);
  // The surface's size, kept by an observer: asking the element for it on
  // every frame would make the browser lay the page out each time.
  const size = useRef(null);
  const draw = useRef(null);
  // Where the cells are, in pixels: worked out again only for a new rig or size.
  const laid = useRef(null);

  draw.current = () => {
    const el = canvas.current;
    if (!el || !size.current) return;
    const { width, height } = size.current;
    const ratio = window.devicePixelRatio || 1;
    const w = Math.round(width * ratio);
    const h = Math.round(height * ratio);
    if (el.width !== w || el.height !== h) { el.width = w; el.height = h; }
    const ctx = el.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!laid.current || laid.current.rig !== rig || laid.current.size !== size.current) {
      laid.current = { rig, size: size.current, bars: rig.ranges.map(({ start, count }, i) => {
        if (!rig.cellMaps[i]) return null;
        const at = rig.points.slice(start, start + count).map((point) => pxOf(size.current, point));
        return { at, ...cellSize(at) };
      }) };
    }
    fixtures.forEach((fix, i) => {
      if (!laid.current.bars[i]) return;
      const { at, w: cw, h: ch } = laid.current.bars[i];
      const { start, count } = rig.ranges[i];
      const lights = preview ? preview.slice(start, start + count)
        : connected ? fixtureCellLights(fix, stateOf(fix), dmx) : null;
      for (let c = 0; c < count; c++) {
        const colour = lights && lights[c] ? colorToCss(lights[c]) : DARK;
        // A lit cell spills a little, as a lamp's glow does.
        if (colour !== DARK && cw >= 6 && ch >= 6) {
          ctx.globalAlpha = 0.3;
          ctx.fillStyle = colour;
          ctx.fillRect(at[c].x - cw / 2 - 2, at[c].y - ch / 2 - 2, cw + 4, ch + 4);
          ctx.globalAlpha = 1;
        }
        ctx.fillStyle = colour;
        ctx.fillRect(at[c].x - cw / 2, at[c].y - ch / 2, cw, ch);
      }
    });
  };

  useLayoutEffect(() => { draw.current(); });
  useLayoutEffect(() => {
    if (!rig.hasPixels) return undefined;
    const observer = new ResizeObserver(([entry]) => {
      size.current = { width: entry.contentRect.width, height: entry.contentRect.height };
      draw.current();
    });
    observer.observe(canvas.current);
    return () => observer.disconnect();
  }, [rig.hasPixels]);

  return rig.hasPixels ? <canvas ref={canvas} class="stage-cells" aria-hidden="true" /> : null;
}

/** A lamp's own light; a bar's is the mean of its cells. */
export function StageGlow({ fix, state, connected, preview = null }) {
  const colour = preview ? colorToCss(preview.length > 1 ? meanLight(preview) : preview[0])
    : connected ? fixtureOutputColor(fix, state, dmxSig.value) : DARK;
  return <i class="stage-glow" style={{ '--light': colour }} />;
}
