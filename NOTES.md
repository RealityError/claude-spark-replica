# Claude Spark Hero Replica

## What We Are Recreating

The reference hero uses one full-bleed Canvas 2D layer behind normal HTML text.
The visual is not a video or SVG animation. It is a procedural cellular animation:

- a light ivory canvas background
- a subtle dotted grid
- a large motif made from rounded, textured cells
- small spark/agent shapes that move across the grid
- a growth cycle that fills a shape from the center outward
- responsive placement that keeps the motif on the right side on desktop

## Proposed Build Plan

1. Create a minimal Vite app with React or vanilla TypeScript.
2. Build a `SparkCellularHero` canvas component.
3. Generate a `19 x 19` mask from either:
   - a hand-authored cell map, easiest for first prototype
   - a `Path2D` silhouette, closer to Anthropic's implementation
4. Pre-render offscreen canvas textures:
   - solid rounded clay cells
   - pixelated/filling transition cells
   - small spark/agent motif
5. Animate growth using grid agents:
   - start from center
   - move to unvisited orthogonal neighbors
   - spawn more agents as the fill progresses
   - fade agents in/out and interpolate movement
6. Add production polish:
   - `devicePixelRatio` canvas scaling
   - `ResizeObserver`
   - `IntersectionObserver`
   - `prefers-reduced-motion` static fallback

## First Prototype Shortcut

For the first pass, use a fixed `19 x 19` mask array and simple textured rounded
rectangles. Once the movement feels right, replace the mask with `Path2D` sampling
and make the textures richer.

