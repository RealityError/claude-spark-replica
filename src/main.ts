import "./styles.css";

const GRID = 19;
const CENTER = 9;
const DEFAULT_STEP_MS = 450;
const DEFAULT_MOVE_MS = 450;
const DEFAULT_CELL_REVEAL_MS = 700;
const DEFAULT_CELL_SOLID_MS = 1900;
const DEFAULT_AGENT_FADE_MS = 350;
const REBASE_RECURSIVE_LAYER = 18;
const SPRITE_SIZE = 608;
const MASK_SAMPLE_SIZE = 152;
const DEFAULT_LOOP_PAUSE_MS = 500;
const DEFAULT_CYCLE_FADE_MS = 0;

const CLAY_COLORS = ["#d97757", "#e08b6e", "#dd8263", "#e29478", "#d17a60", "#e6a085"];
const SOLID_COLORS = ["#ce6c4c", "#c9694c", "#d17052", "#cb6b4e", "#d77a5d"];
const CAPYBARA_PIXEL_PALETTE: Record<string, string> = {
  B: "#d49a56",
  L: "#e4ad68",
  S: "#b97d43",
  D: "#6f5037",
  N: "#765842",
  E: "#171716",
};
const TINTED_CELL_CACHE = new Map<string, HTMLCanvasElement>();

type Cell = {
  x: number;
  y: number;
  index: number;
  distance: number;
  color?: string;
};

type Agent = {
  index: number;
  previousIndex: number;
  since: number;
  bornAt: number;
  dieAt: number;
};

type MipMap = HTMLCanvasElement[];

type TileSprite = {
  full: MipMap;
  flip: HTMLCanvasElement[];
  solid: HTMLCanvasElement;
};

type Simulation = {
  cells: Map<number, number>;
  agents: Agent[];
  lastTick: number;
  ticks: number;
  doneAt: number;
  cycle: number;
};

type Geometry = {
  width: number;
  height: number;
  ratio: number;
  centerX: number;
  centerY: number;
  baseSize: number;
  renderSize: number;
  pitch: number;
  cellSize: number;
};

type SparkSettings = {
  speed: number;
  scale: number;
  positionX: number;
  positionY: number;
  density: number;
  cellFill: number;
  dotAlpha: number;
  cameraDepth: number;
  loopPause: number;
  cycleFade: number;
  threshold: number;
  showDots: boolean;
  autoLoop: boolean;
  cameraMotion: boolean;
};

type PresetKind = "capybara" | "uploaded";

const DEFAULT_SETTINGS: SparkSettings = {
  speed: 1,
  scale: 1,
  positionX: 0.66,
  positionY: 0.5,
  density: 0.95,
  cellFill: 0.78,
  dotAlpha: 0.86,
  cameraDepth: 0.78,
  loopPause: DEFAULT_LOOP_PAUSE_MS,
  cycleFade: DEFAULT_CYCLE_FADE_MS,
  threshold: 0.34,
  showDots: true,
  autoLoop: true,
  cameraMotion: true,
};

function mulberry32(seed: number) {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) | 0;
    let t = Math.imul(value ^ (value >>> 15), 1 | value);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(value: number, min = 0, max = 1) {
  return Math.max(min, Math.min(max, value));
}

function easeOutCubic(value: number) {
  const t = clamp(value);
  return 1 - Math.pow(1 - t, 3);
}

function easeInOut(value: number) {
  const t = clamp(value);
  return t * t * (3 - 2 * t);
}

function zoomSpan(cellFill: number) {
  return Math.log(GRID / cellFill);
}

function roundRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  context.beginPath();
  context.roundRect(x, y, width, height, radius);
}

function createCanvas(size: number, height = size) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = height;
  return canvas;
}

function rowsToCells(rows: string[], palette?: Record<string, string>) {
  const cells: Cell[] = [];

  rows.forEach((row, y) => {
    [...row.padEnd(GRID, ".").slice(0, GRID)].forEach((char, x) => {
      if (char !== ".") {
        cells.push({
          x,
          y,
          index: y * GRID + x,
          distance: Math.hypot(x - CENTER, y - CENTER),
          color: palette?.[char],
        });
      }
    });
  });

  return keepLargestComponent(cells);
}

function normalizeCells(cells: Cell[]) {
  const deduped = new Map<number, Cell>();
  for (const cell of cells) {
    if (cell.x >= 0 && cell.x < GRID && cell.y >= 0 && cell.y < GRID) {
      deduped.set(cell.index, {
        ...cell,
        distance: Math.hypot(cell.x - CENTER, cell.y - CENTER),
        color: cell.color,
      });
    }
  }
  return [...deduped.values()].sort((a, b) => a.distance - b.distance || a.index - b.index);
}

function cellsFromMaskCanvas(canvas: HTMLCanvasElement, threshold = 0.18) {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return [];

  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const cellW = canvas.width / GRID;
  const cellH = canvas.height / GRID;
  const scoredCells: Array<Cell & { score: number }> = [];

  for (let gridY = 0; gridY < GRID; gridY += 1) {
    for (let gridX = 0; gridX < GRID; gridX += 1) {
      let score = 0;
      let samples = 0;
      const startX = Math.floor(gridX * cellW);
      const startY = Math.floor(gridY * cellH);
      const endX = Math.floor((gridX + 1) * cellW);
      const endY = Math.floor((gridY + 1) * cellH);

      for (let y = startY; y < endY; y += 1) {
        for (let x = startX; x < endX; x += 1) {
          const alpha = pixels[(y * canvas.width + x) * 4 + 3] / 255;
          score += alpha;
          samples += 1;
        }
      }

      const average = samples ? score / samples : 0;
      scoredCells.push({
        x: gridX,
        y: gridY,
        index: gridY * GRID + gridX,
        distance: Math.hypot(gridX - CENTER, gridY - CENTER),
        score: average,
      });
    }
  }

  let cells = scoredCells.filter((cell) => cell.score >= threshold);
  if (cells.length < 10) {
    cells = scoredCells
      .filter((cell) => cell.score > 0.025)
      .sort((a, b) => b.score - a.score)
      .slice(0, 54);
  }

  return normalizeCells(cells);
}

function createPathMask(pathData: string) {
  const canvas = createCanvas(MASK_SAMPLE_SIZE);
  const context = canvas.getContext("2d");
  if (!context) return canvas;

  const padding = 9;
  const scale = (MASK_SAMPLE_SIZE - padding * 2) / 100;
  const matrix = new DOMMatrix().translate(padding, padding).scale(scale, scale);
  const transformed = new Path2D();
  transformed.addPath(new Path2D(pathData), matrix);

  context.fillStyle = "#000";
  context.fill(transformed);
  return canvas;
}

function createCapybaraMask() {
  return rowsToCells([
    "...................",
    ".....DD....DD......",
    "....DBD...DBD......",
    "...LBBBBBBBBBB.....",
    "..LBBBBBBBBBBBB....",
    ".LBBBBBBEBBBBBBB...",
    ".BBBNNBBBBBBBBBBB..",
    "BBNNNNNBBBSSBBBBB..",
    "BNNNNNNBBSSSSBBBBB.",
    "BNNNNNBBBBSSSBBBBB.",
    ".BNNNBBBBBBSSBBBBB.",
    ".BBBBBBBBBBBBBBBBB.",
    "..BBBBBBBBBBBBBBBB.",
    "..SBBBBBBBBBBBBBB..",
    "...SBBBBBBBBBBBB...",
    "...SBB..SBB..SBB...",
    "..DDD...DDD..DDD...",
    "..DD....DD...DD....",
    "...................",
  ], CAPYBARA_PIXEL_PALETTE);
}

function buildNeighbors(cells: Cell[]) {
  const valid = new Set(cells.map((cell) => cell.index));
  const neighbors = new Map<number, number[]>();

  for (const cell of cells) {
    const options: number[] = [];
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      const x = cell.x + dx;
      const y = cell.y + dy;
      const index = y * GRID + x;
      if (x >= 0 && x < GRID && y >= 0 && y < GRID && valid.has(index)) {
        options.push(index);
      }
    }
    neighbors.set(cell.index, options);
  }

  return neighbors;
}

function keepLargestComponent(cells: Cell[], minComponentSize = 2) {
  const normalized = normalizeCells(cells);
  const cellMap = new Map(normalized.map((cell) => [cell.index, cell]));
  const valid = new Set(normalized.map((cell) => cell.index));
  const visited = new Set<number>();
  const components: Cell[][] = [];
  const neighborIndexes = (index: number) => {
    const x = index % GRID;
    const y = Math.floor(index / GRID);
    const result: number[] = [];
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (!dx && !dy) continue;
        const nextX = x + dx;
        const nextY = y + dy;
        const next = nextY * GRID + nextX;
        if (nextX >= 0 && nextY >= 0 && nextX < GRID && nextY < GRID && valid.has(next)) {
          result.push(next);
        }
      }
    }
    return result;
  };

  for (const cell of normalized) {
    if (visited.has(cell.index)) continue;
    const component: Cell[] = [];
    const queue = [cell.index];
    visited.add(cell.index);

    for (let head = 0; head < queue.length; head += 1) {
      const index = queue[head];
      const item = cellMap.get(index);
      if (item) component.push(item);
      for (const neighbor of neighborIndexes(index)) {
        if (!visited.has(neighbor)) {
          visited.add(neighbor);
          queue.push(neighbor);
        }
      }
    }

    if (component.length >= minComponentSize) {
      components.push(component);
    }
  }

  if (!components.length) return normalized;
  components.sort((a, b) => b.length - a.length);
  return normalizeCells(components[0]);
}

function loadImageFromFile(file: File) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    const url = URL.createObjectURL(file);
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("图片加载失败，请换一张 PNG、JPG 或 SVG。"));
    };
    image.src = url;
  });
}

async function createMaskFromImageFile(file: File, threshold: number) {
  const image = await loadImageFromFile(file);
  const sampleSize = GRID * 20;
  const cellSize = sampleSize / GRID;
  const canvas = createCanvas(sampleSize);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    throw new Error("无法读取图片像素。");
  }

  context.clearRect(0, 0, sampleSize, sampleSize);
  const sourceW = image.naturalWidth || image.width;
  const sourceH = image.naturalHeight || image.height;
  const scale = Math.min(sampleSize / sourceW, sampleSize / sourceH) * 0.88;
  const drawW = sourceW * scale;
  const drawH = sourceH * scale;
  context.drawImage(image, (sampleSize - drawW) / 2, (sampleSize - drawH) / 2, drawW, drawH);

  const pixels = context.getImageData(0, 0, sampleSize, sampleSize).data;
  const scoredCells: Array<Cell & { score: number }> = [];

  for (let gridY = 0; gridY < GRID; gridY += 1) {
    for (let gridX = 0; gridX < GRID; gridX += 1) {
      let score = 0;
      let samples = 0;
      const startX = Math.floor(gridX * cellSize);
      const startY = Math.floor(gridY * cellSize);
      const endX = Math.floor((gridX + 1) * cellSize);
      const endY = Math.floor((gridY + 1) * cellSize);

      for (let y = startY; y < endY; y += 1) {
        for (let x = startX; x < endX; x += 1) {
          const offset = (y * sampleSize + x) * 4;
          const r = pixels[offset];
          const g = pixels[offset + 1];
          const b = pixels[offset + 2];
          const a = pixels[offset + 3];
          const alpha = a / 255;
          if (alpha <= 0.03) {
            samples += 1;
            continue;
          }
          const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
          const saturation = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
          const transparentShape = a < 250 ? 1 : 0;
          const pixelScore = alpha * Math.max(1 - luminance, saturation * 0.72, transparentShape);
          score += pixelScore;
          samples += 1;
        }
      }

      const average = samples ? score / samples : 0;
      const index = gridY * GRID + gridX;
      scoredCells.push({
        x: gridX,
        y: gridY,
        index,
        distance: Math.hypot(gridX - CENTER, gridY - CENTER),
        score: average,
      });
    }
  }

  let cells = scoredCells.filter((cell) => cell.score >= threshold);
  if (cells.length < 6) {
    cells = scoredCells
      .filter((cell) => cell.score > 0.018)
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(6, Math.round(GRID * GRID * 0.08)));
  }

  if (!cells.length) {
    throw new Error("没有采样到有效形状。试试降低 Logo 阈值。");
  }

  return normalizeCells(cells);
}

function drawSolidCell(seed: number) {
  const rng = mulberry32(seed * 9239 + 49157);
  const canvas = createCanvas(160);
  const context = canvas.getContext("2d");
  if (!context) return canvas;

  const radius = 31;
  roundRect(context, 10, 10, 140, 140, radius);
  context.fillStyle = SOLID_COLORS[seed % SOLID_COLORS.length];
  context.fill();
  context.save();
  context.clip();

  for (let i = 0; i < 5; i += 1) {
    const x = 160 * rng();
    const y = 160 * rng();
    const radius = 160 * (0.24 + rng() * 0.42);
    const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, CLAY_COLORS[Math.floor(rng() * CLAY_COLORS.length)]);
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    context.globalAlpha = 0.2 + rng() * 0.16;
    context.fillStyle = gradient;
    context.fillRect(0, 0, 160, 160);
  }

  context.globalAlpha = 0.045;
  for (let i = 0; i < 160; i += 1) {
    const speck = 1 + rng() * 2.4;
    context.fillStyle = CLAY_COLORS[Math.floor(rng() * CLAY_COLORS.length)];
    context.fillRect(160 * rng(), 160 * rng(), speck, speck);
  }

  context.restore();
  context.globalAlpha = 0.11;
  context.strokeStyle = "#c9694c";
  context.lineWidth = 5;
  context.shadowColor = "#cf6e50";
  context.shadowBlur = 6;
  roundRect(context, 10, 10, 140, 140, radius);
  context.stroke();
  context.globalAlpha = 1;
  context.shadowBlur = 0;

  return canvas;
}

function drawTintedCell(color: string, seed: number) {
  const cacheKey = `${color}:${seed}`;
  const cached = TINTED_CELL_CACHE.get(cacheKey);
  if (cached) return cached;

  const rng = mulberry32(seed * 9239 + 73037);
  const canvas = createCanvas(160);
  const context = canvas.getContext("2d");
  if (!context) return canvas;

  roundRect(context, 10, 10, 140, 140, 31);
  context.fillStyle = color;
  context.fill();
  context.save();
  context.clip();

  context.globalAlpha = 0.16;
  context.fillStyle = "#ffffff";
  context.fillRect(16, 12, 80 + rng() * 28, 44 + rng() * 18);

  context.globalAlpha = 0.13;
  context.fillStyle = "#5b3925";
  context.fillRect(30 + rng() * 16, 92 + rng() * 12, 104, 46);

  context.globalAlpha = 0.055;
  for (let i = 0; i < 130; i += 1) {
    const speck = 1 + rng() * 2.2;
    context.fillStyle = rng() > 0.5 ? "#fff1d2" : "#6f4429";
    context.fillRect(160 * rng(), 160 * rng(), speck, speck);
  }

  context.restore();
  context.globalAlpha = 0.12;
  context.strokeStyle = "#6f4429";
  context.lineWidth = 5;
  roundRect(context, 10, 10, 140, 140, 31);
  context.stroke();
  context.globalAlpha = 1;
  TINTED_CELL_CACHE.set(cacheKey, canvas);
  return canvas;
}

function createGridOrder(seed: number) {
  const rng = mulberry32((0x9e3779b1 * seed) >>> 0);
  const added = new Set<number>();
  const frontier: Cell[] = [];
  const cells: Cell[] = [];

  const add = (x: number, y: number) => {
    const index = y * GRID + x;
    if (added.has(index)) return false;
    added.add(index);
    cells.push({ x, y, index, distance: Math.hypot(x - CENTER, y - CENTER) });
    return true;
  };

  const addFrontier = (x: number, y: number) => {
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      const nextX = x + dx;
      const nextY = y + dy;
      const index = nextY * GRID + nextX;
      if (nextX >= 0 && nextY >= 0 && nextX < GRID && nextY < GRID && !added.has(index)) {
        frontier.push({
          x: nextX,
          y: nextY,
          index,
          distance: Math.hypot(nextX - CENTER, nextY - CENTER),
        });
      }
    }
  };

  add(CENTER, CENTER);
  for (let arm = 0; arm < 5 + Math.floor(rng() * 3); arm += 1) {
    let x = CENTER;
    let y = CENTER;
    for (let step = 0; step < GRID * 2; step += 1) {
      const options = [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ].filter(([dx, dy]) => {
        const nextX = x + dx;
        const nextY = y + dy;
        return (
          nextX >= 0 &&
          nextY >= 0 &&
          nextX < GRID &&
          nextY < GRID &&
          !added.has(nextY * GRID + nextX)
        );
      });
      if (!options.length) break;
      let chosen = options[0];
      let score = -Infinity;
      for (const option of options) {
        const nextX = x + option[0];
        const nextY = y + option[1];
        const optionScore = Math.hypot(nextX - CENTER, nextY - CENTER) + rng() * 1.15;
        if (optionScore > score) {
          score = optionScore;
          chosen = option;
        }
      }
      x += chosen[0];
      y += chosen[1];
      add(x, y);
      if (x === 0 || y === 0 || x === GRID - 1 || y === GRID - 1) break;
    }
  }

  for (const cell of cells) {
    addFrontier(cell.x, cell.y);
  }

  while (cells.length < GRID * GRID && frontier.length) {
    const picked = Math.floor(rng() * frontier.length);
    const next = frontier[picked];
    frontier[picked] = frontier[frontier.length - 1];
    frontier.pop();
    if (add(next.x, next.y)) {
      addFrontier(next.x, next.y);
    }
  }

  return cells;
}

function createGridSprite(
  size: number,
  order: Cell[],
  count: number,
  seed: number,
  textures: HTMLCanvasElement[],
  cellFill = 0.78,
  colorByIndex?: Map<number, string>,
) {
  const canvas = createCanvas(size);
  const context = canvas.getContext("2d");
  if (!context) return canvas;

  const pitch = size / GRID;
  const tileSize = pitch * cellFill;
  const offset = (pitch - tileSize) / 2;
  const max = Math.min(count, order.length);

  for (let i = 0; i < max; i += 1) {
    const cell = order[i];
    const textureIndex = Math.abs((cell.x * 13 + cell.y * 29 + seed) % textures.length);
    const color = colorByIndex?.get(cell.index);
    const texture = color ? drawTintedCell(color, cell.index) : textures[textureIndex];
    context.drawImage(
      texture,
      cell.x * pitch + offset,
      cell.y * pitch + offset,
      tileSize,
      tileSize,
    );
  }

  context.globalCompositeOperation = "destination-in";
  context.fillStyle = "#000";
  roundRect(context, 0, 0, size, size, size * 0.18);
  context.fill();
  context.globalCompositeOperation = "source-over";
  return canvas;
}

function createMipMaps(source: HTMLCanvasElement): MipMap {
  const levels: MipMap = [source];
  let current = source;
  while (current.width > 38) {
    const nextSize = Math.max(19, Math.floor(current.width / 2));
    const next = createCanvas(nextSize);
    const context = next.getContext("2d");
    if (!context) break;
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(current, 0, 0, nextSize, nextSize);
    levels.push(next);
    current = next;
  }
  return levels;
}

function pickMipMap(levels: MipMap, targetSize: number) {
  if (!levels.length) return null;
  let selected = levels[0];
  for (const level of levels) {
    selected = level;
    if (level.width <= targetSize * 1.8) break;
  }
  return selected;
}

class CellularSpark {
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D;
  private readonly cellTextures = Array.from({ length: 12 }, (_, index) => drawSolidCell(index + 1));
  private readonly resizeObserver: ResizeObserver;
  private readonly intersectionObserver: IntersectionObserver;
  private readonly reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  private settings: SparkSettings = { ...DEFAULT_SETTINGS };
  private presetKind: PresetKind = "capybara";
  private cells = createCapybaraMask();
  private cellSet = new Set(this.cells.map((cell) => cell.index));
  private neighbors = buildNeighbors(this.cells);
  private growthSeeds = this.computeGrowthSeeds();
  private reachableCount = Math.max(1, this.computeReachableCount(this.growthSeeds));
  private startIndex = this.findStartIndex(this.cells);
  private motifTexture = createCanvas(SPRITE_SIZE);
  private agentSprite: MipMap = [];
  private tileSprites: TileSprite[] = [];
  private cellLookup = new Map<number, Cell>();
  private tintedCellCache = new Map<string, HTMLCanvasElement>();
  private transitionCanvas: HTMLCanvasElement | null = null;
  private transitionStartedAt = 0;
  private geometry: Geometry = {
    width: 0,
    height: 0,
    ratio: 1,
    centerX: 0,
    centerY: 0,
    baseSize: 760,
    renderSize: 760,
    pitch: 48,
    cellSize: 36,
  };
  private zoomPosition = 0;
  private zoomVelocity = 0;
  private lastFrameTime = 0;
  private rng = mulberry32(0xc1a0de);
  private simulation: Simulation = this.createSimulation(performance.now(), 0);
  private animationFrame = 0;
  private running = false;
  private visible = false;

  constructor(canvas: HTMLCanvasElement) {
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) {
      throw new Error("Canvas 2D context is unavailable.");
    }
    this.canvas = canvas;
    this.context = context;
    this.resizeObserver = new ResizeObserver(() => {
      this.resize();
      this.restart();
    });
    this.intersectionObserver = new IntersectionObserver(
      ([entry]) => {
        this.visible = entry.isIntersecting;
        if (this.visible) {
          this.start();
        } else {
          this.stop();
        }
      },
      { threshold: 0.08 },
    );

    this.rebuildShapeAssets();
    this.resize();
    this.resizeObserver.observe(this.canvas);
    this.intersectionObserver.observe(this.canvas);

    if (this.reducedMotion) {
      this.drawStatic();
    }
  }

  restart() {
    const now = performance.now();
    this.rng = mulberry32((0xc1a0de + Math.floor(now)) >>> 0);
    this.simulation = this.createSimulation(now, 0);
    this.zoomPosition = 0;
    this.zoomVelocity = 0;
    this.lastFrameTime = now;
    this.transitionCanvas = null;
    this.transitionStartedAt = 0;
    if (this.reducedMotion) {
      this.drawStatic();
      return;
    }
    if (this.visible) {
      this.start();
    } else {
      this.render(now);
    }
  }

  updateSettings(settings: Partial<SparkSettings>) {
    const shouldRebuildMotif = typeof settings.cellFill === "number" && settings.cellFill !== this.settings.cellFill;
    this.settings = { ...this.settings, ...settings };
    if (shouldRebuildMotif) {
      this.rebuildShapeAssets();
    }
    this.resize();
    this.render(performance.now());
  }

  setMask(cells: Cell[], presetKind: PresetKind = "uploaded") {
    const normalized = normalizeCells(cells);
    if (!normalized.length) return;
    this.presetKind = presetKind;
    this.cells = normalized;
    this.rebuildShapeAssets();
    this.restart();
  }

  resetMask() {
    this.setMask(createCapybaraMask(), "capybara");
    return this.cells.length;
  }

  getCellCount() {
    return this.cells.length;
  }

  async useLogo(file: File, threshold: number) {
    const cells = await createMaskFromImageFile(file, threshold);
    this.setMask(cells, "uploaded");
    return cells.length;
  }

  destroy() {
    this.stop();
    this.resizeObserver.disconnect();
    this.intersectionObserver.disconnect();
  }

  private findStartIndex(cells: Cell[]) {
    return cells[0]?.index ?? CENTER * GRID + CENTER;
  }

  private computeGrowthSeeds() {
    const visited = new Set<number>();
    const components: number[][] = [];

    for (const cell of this.cells) {
      if (visited.has(cell.index)) continue;
      const component: number[] = [];
      const queue = [cell.index];
      visited.add(cell.index);

      for (let head = 0; head < queue.length; head += 1) {
        const index = queue[head];
        component.push(index);
        for (const neighbor of this.neighbors.get(index) ?? []) {
          if (!visited.has(neighbor)) {
            visited.add(neighbor);
            queue.push(neighbor);
          }
        }
      }

      components.push(component);
    }

    components.sort((a, b) => b.length - a.length);
    if (this.presetKind === "capybara") {
      const component = components[0] ?? [];
      const centerIndex = CENTER * GRID + CENTER;
      if (component.includes(centerIndex)) {
        return [centerIndex];
      }
      let best = component[0];
      let bestScore = Infinity;
      for (const index of component) {
        const x = index % GRID;
        const y = Math.floor(index / GRID);
        const score = Math.hypot(x - CENTER, y - CENTER);
        if (score < bestScore) {
          bestScore = score;
          best = index;
        }
      }
      return typeof best === "number" ? [best] : [this.startIndex];
    }

    const anchors = [
      { x: 8, y: 9 },
      { x: 3, y: 8 },
      { x: 13, y: 9 },
      { x: 6, y: 15 },
      { x: 12, y: 15 },
    ];

    return components.flatMap((component, componentIndex) => {
      const localAnchors = componentIndex === 0 ? anchors : [{ x: CENTER, y: CENTER }];
      const seeds: number[] = [];
      for (const anchor of localAnchors) {
        let best = component[0];
        let bestScore = Infinity;
        for (const index of component) {
          const x = index % GRID;
          const y = Math.floor(index / GRID);
          const score = Math.hypot(x - anchor.x, y - anchor.y);
          if (score < bestScore) {
            bestScore = score;
            best = index;
          }
        }
        if (!seeds.includes(best)) seeds.push(best);
      }
      return seeds;
    });
  }

  private computeReachableCount(seeds: number[]) {
    const seen = new Set<number>();
    const queue: number[] = [];

    for (const seed of seeds) {
      if (this.cellSet.has(seed) && !seen.has(seed)) {
        seen.add(seed);
        queue.push(seed);
      }
    }

    for (let head = 0; head < queue.length; head += 1) {
      for (const neighbor of this.neighbors.get(queue[head]) ?? []) {
        if (!seen.has(neighbor)) {
          seen.add(neighbor);
          queue.push(neighbor);
        }
      }
    }

    return seen.size || this.cells.length || 1;
  }

  private createTileSprites(): TileSprite[] {
    const colorByIndex = new Map(
      this.cells
        .filter((cell) => cell.color)
        .map((cell) => [cell.index, cell.color as string]),
    );
    const motifOrder = [...this.cells].sort((a, b) => a.distance - b.distance || a.index - b.index);
    return Array.from({ length: 8 }, (_, index) => {
      const seed = index + 1;
      return {
        full: createMipMaps(
          createGridSprite(
            SPRITE_SIZE,
            motifOrder,
            motifOrder.length,
            seed,
            this.cellTextures,
            this.settings.cellFill,
            colorByIndex,
          ),
        ),
        flip: Array.from({ length: 8 }, (_, frame) =>
          createGridSprite(
            152,
            motifOrder,
            Math.ceil(((frame + 1) / 8) * motifOrder.length),
            seed,
            this.cellTextures,
            this.settings.cellFill,
            colorByIndex,
          ),
        ),
        solid: drawSolidCell(seed + 60),
      };
    });
  }

  private rebuildShapeAssets() {
    this.cellSet = new Set(this.cells.map((cell) => cell.index));
    this.cellLookup = new Map(this.cells.map((cell) => [cell.index, cell]));
    this.tintedCellCache = new Map();
    this.neighbors = buildNeighbors(this.cells);
    this.growthSeeds = this.computeGrowthSeeds();
    this.reachableCount = Math.max(1, this.computeReachableCount(this.growthSeeds));
    this.startIndex = this.findStartIndex(this.cells);
    this.tileSprites = this.createTileSprites();
    this.motifTexture = this.createMotifTexture(this.cells);
    this.agentSprite = createMipMaps(this.motifTexture);
  }

  private createMotifTexture(cells: Cell[]) {
    const canvas = createCanvas(SPRITE_SIZE);
    const context = canvas.getContext("2d");
    if (!context) return canvas;

    const pitch = SPRITE_SIZE / GRID;
    const size = pitch * this.settings.cellFill;
    const offset = (pitch - size) / 2;
    for (const cell of cells) {
      const texture = cell.color
        ? this.getTintedCell(cell.color, cell.index)
        : this.cellTextures[cell.index % this.cellTextures.length];
      context.drawImage(
        texture,
        cell.x * pitch + offset,
        cell.y * pitch + offset,
        size,
        size,
      );
    }
    context.globalCompositeOperation = "destination-in";
    context.fillStyle = "#000";
    roundRect(context, 0, 0, SPRITE_SIZE, SPRITE_SIZE, SPRITE_SIZE * 0.18);
    context.fill();
    context.globalCompositeOperation = "source-over";
    return canvas;
  }

  private getTintedCell(color: string, seed: number) {
    const key = `${color}:${seed}`;
    const cached = this.tintedCellCache.get(key);
    if (cached) return cached;
    const texture = drawTintedCell(color, seed);
    this.tintedCellCache.set(key, texture);
    return texture;
  }

  private createSimulation(now: number, cycle: number, instantAgents = false, seedLeadMs = 0): Simulation {
    return {
      cells: new Map(),
      agents: this.growthSeeds.map((seed) => ({
        index: seed,
        previousIndex: seed,
        since: now,
        bornAt: instantAgents ? now - Math.max(seedLeadMs, DEFAULT_AGENT_FADE_MS / this.settings.speed) : now,
        dieAt: 0,
      })),
      lastTick: now,
      ticks: 0,
      doneAt: 0,
      cycle,
    };
  }

  private start() {
    if (this.running || this.reducedMotion) return;
    this.running = true;
    this.animationFrame = requestAnimationFrame((time) => this.frame(time));
  }

  private stop() {
    if (!this.running) return;
    this.running = false;
    cancelAnimationFrame(this.animationFrame);
  }

  private frame(time: number) {
    if (!this.running) return;
    this.advance(time);
    this.updateRecursiveLens(time);
    this.render(time);
    if (this.simulation.doneAt && !this.settings.autoLoop && Math.abs(this.zoomVelocity) < 0.0005) {
      this.stop();
      return;
    }
    this.animationFrame = requestAnimationFrame((nextTime) => this.frame(nextTime));
  }

  private resize() {
    const rect = this.canvas.getBoundingClientRect();
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    this.canvas.width = Math.round(width * ratio);
    this.canvas.height = Math.round(height * ratio);
    this.context.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.context.imageSmoothingEnabled = true;
    this.context.imageSmoothingQuality = "high";

    const desktop = width >= 992;
    const baseSize = desktop
      ? 0.58 * Math.min(width * 0.6, height)
      : 0.5 * Math.min(width * 0.92, height * 0.62);
    const renderSize = baseSize * this.settings.scale;
    const pitch = (2 * renderSize) / GRID;

    this.geometry = {
      width,
      height,
      ratio,
      centerX: width * this.settings.positionX,
      centerY: height * this.settings.positionY,
      baseSize,
      renderSize,
      pitch,
      cellSize: pitch * this.settings.cellFill,
    };
  }

  private advance(time: number) {
    const simulation = this.simulation;
    const stepMs = DEFAULT_STEP_MS / this.settings.speed;
    const loopPause = this.settings.loopPause / this.settings.speed;
    const doneAge = simulation.doneAt ? time - simulation.doneAt : 0;

    if (
      simulation.doneAt &&
      doneAge >= loopPause &&
      this.settings.cameraMotion &&
      this.settings.autoLoop
    ) {
      if (this.settings.cycleFade > 0) {
        this.captureTransitionFrame(time);
      }
      this.advanceCycle(time);
      return;
    }

    if (
      simulation.doneAt &&
      this.settings.autoLoop &&
      doneAge > loopPause &&
      !this.settings.cameraMotion
    ) {
      this.restart();
      return;
    }

    while (!simulation.doneAt && time - simulation.lastTick >= stepMs) {
      simulation.lastTick += stepMs;
      simulation.ticks += 1;
      const tickTime = simulation.lastTick;
      const occupied = new Set(
        simulation.agents.filter((agent) => !agent.dieAt).map((agent) => agent.index),
      );
      const nextAgents: Agent[] = [];

      for (const agent of simulation.agents) {
        if (agent.dieAt) {
          if (tickTime - agent.dieAt < DEFAULT_AGENT_FADE_MS / this.settings.speed) {
            nextAgents.push(agent);
          }
          continue;
        }

        simulation.cells.set(agent.index, tickTime);
        const options = (this.neighbors.get(agent.index) ?? []).filter(
          (index) => !simulation.cells.has(index) && !occupied.has(index),
        );

        if (!options.length) {
          agent.dieAt = tickTime;
          nextAgents.push(agent);
          continue;
        }

        const nextIndex = options[Math.floor(this.rng() * options.length)];
        agent.previousIndex = agent.index;
        agent.index = nextIndex;
        agent.since = tickTime;
        occupied.add(nextIndex);
        nextAgents.push(agent);
      }

      simulation.agents = nextAgents;
      this.spawnAgents(tickTime, occupied);

      const liveCount = simulation.agents.filter((agent) => !agent.dieAt).length;
      if (simulation.cells.size >= this.reachableCount && liveCount === 0) {
        simulation.doneAt = tickTime;
      }
    }
  }

  private advanceCycle(time: number) {
    let nextCycle = this.simulation.cycle + 1;
    if (nextCycle >= REBASE_RECURSIVE_LAYER) {
      const unit = zoomSpan(this.settings.cellFill);
      const shift = Math.floor(REBASE_RECURSIVE_LAYER / 2);
      nextCycle -= shift;
      this.zoomPosition -= shift * unit;
    }
    this.rng = mulberry32((0xc1a0de + Math.floor(time) + nextCycle * 9011) >>> 0);
    this.simulation = this.createSimulation(time, nextCycle, true, this.settings.loopPause / this.settings.speed);
  }

  private updateRecursiveLens(time: number) {
    const target = this.getZoomTarget();
    const deltaMs = Math.min(50, Math.max(0, time - (this.lastFrameTime || time)));
    this.lastFrameTime = time;
    const step = deltaMs / 1000;
    const stiffness = 6.2 * this.settings.cameraDepth;
    const damping = 5.4;
    const acceleration = stiffness * (target - this.zoomPosition) - damping * this.zoomVelocity;
    this.zoomVelocity += acceleration * step;
    this.zoomPosition += this.zoomVelocity * step;
    if (!Number.isFinite(this.zoomPosition)) {
      this.zoomPosition = target;
      this.zoomVelocity = 0;
    }
  }

  private getZoomTarget() {
    if (!this.settings.cameraMotion) return 0;
    const progress = this.simulation.cells.size / this.reachableCount;
    const phaseTarget = -0.04 + 0.34 * progress;
    const completed = this.simulation.doneAt ? 1 : phaseTarget;
    return (this.simulation.cycle + completed) * zoomSpan(this.settings.cellFill);
  }

  private captureTransitionFrame(time: number) {
    const { width, height, ratio } = this.geometry;
    if (!width || !height) return;
    const canvas = createCanvas(Math.max(1, Math.round(width * ratio)), Math.max(1, Math.round(height * ratio)));
    const context = canvas.getContext("2d");
    if (!context) return;
    context.drawImage(this.canvas, 0, 0);
    this.transitionCanvas = canvas;
    this.transitionStartedAt = time;
  }

  private spawnAgents(tickTime: number, occupied: Set<number>) {
    const simulation = this.simulation;
    const liveCount = simulation.agents.filter((agent) => !agent.dieAt).length;
    const maxAgents = Math.round((this.presetKind === "capybara" ? 18 : 48) * this.settings.density);
    const phaseCycle = simulation.cycle % 3;
    const growthSpeed = (this.presetKind === "capybara" ? 5.4 : 7) / (1 + 0.25 * phaseCycle);
    const target = Math.min(maxAgents, Math.max(this.growthSeeds.length, Math.floor((simulation.ticks / growthSpeed) ** 2)));
    const frontier = this.getFrontier(occupied);
    let count = liveCount;

    while (count < target && frontier.length) {
      const pick = Math.floor(this.rng() * frontier.length);
      const index = frontier[pick];
      frontier[pick] = frontier[frontier.length - 1];
      frontier.pop();
      if (occupied.has(index) || simulation.cells.has(index)) continue;
      simulation.agents.push({
        index,
        previousIndex: index,
        since: tickTime,
        bornAt: tickTime,
        dieAt: 0,
      });
      occupied.add(index);
      count += 1;
    }
  }

  private getFrontier(occupied: Set<number>) {
    const frontier = new Set<number>();

    for (const index of this.simulation.cells.keys()) {
      for (const neighbor of this.neighbors.get(index) ?? []) {
        if (!this.simulation.cells.has(neighbor) && !occupied.has(neighbor)) {
          frontier.add(neighbor);
        }
      }
    }

    if (!frontier.size) {
      for (const cell of this.cells) {
        if (!this.simulation.cells.has(cell.index) && !occupied.has(cell.index)) {
          frontier.add(cell.index);
          break;
        }
      }
    }

    return [...frontier];
  }

  private render(time: number) {
    const { width, height } = this.geometry;
    this.updateRenderScale();
    this.context.fillStyle = "#faf9f5";
    this.context.fillRect(0, 0, width, height);
    if (this.settings.showDots) {
      this.drawDotGrid();
    }
    this.drawCells(time);
    this.drawAgents(time);
    this.drawTransition(time);
  }

  private drawTransition(time: number) {
    if (!this.transitionCanvas) return;
    const progress = clamp((time - this.transitionStartedAt) / this.settings.cycleFade);
    const alpha = Math.pow(1 - progress, 2);
    if (alpha <= 0.01) {
      this.transitionCanvas = null;
      return;
    }
    this.context.globalAlpha = alpha;
    this.context.drawImage(this.transitionCanvas, 0, 0, this.geometry.width, this.geometry.height);
    this.context.globalAlpha = 1;
  }

  private updateRenderScale() {
    const renderSize =
      this.geometry.baseSize *
      this.settings.scale *
      Math.exp((this.simulation.cycle || 0) * zoomSpan(this.settings.cellFill) - this.zoomPosition);
    const pitch = (2 * renderSize) / GRID;
    this.geometry.renderSize = renderSize;
    this.geometry.pitch = pitch;
    this.geometry.cellSize = pitch * this.settings.cellFill;
  }

  private drawStatic() {
    const now = performance.now();
    this.simulation = {
      cells: new Map(this.cells.map((cell) => [cell.index, now - DEFAULT_CELL_SOLID_MS])),
      agents: [],
      lastTick: now,
      ticks: 0,
      doneAt: now,
      cycle: 0,
    };
    this.render(now);
  }

  private drawDotGrid() {
    const { width, height, centerX, centerY, pitch } = this.geometry;
    const dot = (spacing: number, alpha: number) => {
      if (spacing < 2 || ((width / spacing + 2) * (height / spacing + 2)) > 12000) {
        return;
      }
      const offsetX = ((((centerX + spacing / 2) % spacing) + spacing) % spacing) - spacing;
      const offsetY = ((((centerY + spacing / 2) % spacing) + spacing) % spacing) - spacing;
      this.context.fillStyle = "#c9c6bc";
      this.context.globalAlpha = alpha * this.settings.dotAlpha;
      for (let yy = offsetY; yy <= height + spacing; yy += spacing) {
        for (let xx = offsetX; xx <= width + spacing; xx += spacing) {
          this.context.fillRect(Math.round(xx), Math.round(yy), 2, 2);
        }
      }
      this.context.globalAlpha = 1;
    };

    dot(pitch, 0.28);
    dot((pitch * this.settings.cellFill) / GRID, 0.16);
  }

  private drawCells(time: number) {
    const { cellSize } = this.geometry;
    const revealMs = DEFAULT_CELL_REVEAL_MS / this.settings.speed;
    const solidMs = DEFAULT_CELL_SOLID_MS / this.settings.speed;

    for (const [index, bornAt] of this.simulation.cells) {
      if (!this.cellSet.has(index)) continue;
      const age = time - bornAt;
      const [x, y] = this.cellToPosition(index);
      const spriteSet = this.tileSprites[index % this.tileSprites.length];
      const color = this.cellLookup.get(index)?.color;

      if (age < revealMs) {
        const frame = Math.max(0, Math.min(7, Math.floor((age / revealMs) * 8)));
        this.context.globalAlpha = 0.46 + 0.54 * easeOutCubic(age / revealMs);
        this.drawSprite(spriteSet.flip[frame], x, y, cellSize);
        this.context.globalAlpha = 1;
        continue;
      }

      const solidAlpha = easeInOut((age - revealMs) / (solidMs - revealMs));
      if (solidAlpha < 1) {
        this.drawSprite(pickMipMap(spriteSet.full, cellSize * this.geometry.ratio), x, y, cellSize);
      }
      if (solidAlpha > 0) {
        this.context.globalAlpha = solidAlpha;
        this.drawSprite(color ? this.getTintedCell(color, index) : spriteSet.solid, x, y, cellSize);
      }
      this.context.globalAlpha = 1;
    }
  }

  private drawAgents(time: number) {
    const { cellSize } = this.geometry;
    const size = cellSize;
    const moveMs = DEFAULT_MOVE_MS / this.settings.speed;
    const fadeMs = DEFAULT_AGENT_FADE_MS / this.settings.speed;

    for (const agent of this.simulation.agents) {
      const move = easeOutCubic((time - agent.since) / moveMs);
      const [fromX, fromY] = this.cellToPosition(agent.previousIndex);
      const [toX, toY] = this.cellToPosition(agent.index);
      const x = fromX + (toX - fromX) * move;
      const y = fromY + (toY - fromY) * move;
      const bornAlpha = easeOutCubic((time - agent.bornAt) / fadeMs);
      const dieAlpha = agent.dieAt ? 1 - easeOutCubic((time - agent.dieAt) / fadeMs) : 1;
      const normalAlpha = this.presetKind === "capybara" ? 0.68 : 0.84;
      const handoffBlend = agent.bornAt < agent.since
        ? 1 - easeInOut((time - agent.since) / moveMs)
        : 0;
      const maxAlpha = normalAlpha + (1 - normalAlpha) * handoffBlend;
      const alpha = clamp(maxAlpha * bornAlpha * dieAlpha);

      if (alpha <= 0.01) continue;
      this.context.globalAlpha = alpha;
      this.drawSprite(pickMipMap(this.agentSprite, size * this.geometry.ratio), x, y, size);
      this.context.globalAlpha = 1;
    }
  }

  private drawSprite(sprite: CanvasImageSource | null, x: number, y: number, size: number) {
    if (!sprite || size < 0.35) return;
    this.context.drawImage(sprite, x - size / 2, y - size / 2, size, size);
  }

  private cellToPosition(index: number): [number, number] {
    const x = index % GRID;
    const y = Math.floor(index / GRID);
    return [
      this.geometry.centerX + (x - CENTER) * this.geometry.pitch,
      this.geometry.centerY + (y - CENTER) * this.geometry.pitch,
    ];
  }
}

const canvas = document.querySelector<HTMLCanvasElement>("#spark-canvas");
const panel = document.querySelector<HTMLElement>("#control-panel");
const panelToggle = document.querySelector<HTMLButtonElement>("#panel-toggle");
const panelClose = document.querySelector<HTMLButtonElement>("#panel-close");
const resetSettings = document.querySelector<HTMLButtonElement>("#reset-settings");
const resetMask = document.querySelector<HTMLButtonElement>("#reset-mask");
const logoUpload = document.querySelector<HTMLInputElement>("#logo-upload");
const maskStatus = document.querySelector<HTMLElement>("#mask-status");

if (!canvas) {
  throw new Error("Missing #spark-canvas.");
}

const spark = new CellularSpark(canvas);
let activeLogoFile: File | null = null;
let thresholdTimer = 0;

function setPanelOpen(open: boolean) {
  if (!panel || !panelToggle) return;
  panel.hidden = !open;
  panelToggle.setAttribute("aria-expanded", String(open));
}

function setDebugVisible(visible: boolean) {
  document.querySelectorAll<HTMLElement>(".debug-ui").forEach((element) => {
    element.classList.toggle("debug-visible", visible);
  });
  if (!visible) {
    setPanelOpen(false);
  }
}

function formatPercent(value: number) {
  return `${Math.round(value * 100)}%`;
}

function formatPosition(value: number) {
  return `${Math.round(value * 100)}%`;
}

function setStatus(text: string) {
  if (maskStatus) {
    maskStatus.textContent = text;
  }
}

function getInput(id: string) {
  const input = document.querySelector<HTMLInputElement>(`#${id}`);
  if (!input) {
    throw new Error(`Missing #${id}.`);
  }
  return input;
}

function getOutput(id: string) {
  const output = document.querySelector<HTMLOutputElement>(`#${id}-value`);
  if (!output) {
    throw new Error(`Missing #${id}-value.`);
  }
  return output;
}

function bindRange(
  id: string,
  format: (value: number) => string,
  onInput: (value: number) => void,
) {
  const input = getInput(id);
  const output = getOutput(id);
  const update = () => {
    const value = Number(input.value);
    output.value = format(value);
    onInput(value);
  };
  input.addEventListener("input", update);
  update();
}

function setRangeValue(id: string, value: number) {
  const input = getInput(id);
  input.value = String(value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function setCheckboxValue(id: string, checked: boolean) {
  const input = getInput(id);
  input.checked = checked;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

async function applyLogoMask(file: File) {
  try {
    setStatus("正在采样 Logo...");
    const threshold = Number(getInput("threshold").value);
    const count = await spark.useLogo(file, threshold);
    setStatus(`当前形状：${file.name}，采样 ${count} 个格子`);
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "Logo 采样失败。");
  }
}

bindRange("speed", (value) => `${value.toFixed(1)}x`, (value) => {
  spark.updateSettings({ speed: value });
});
bindRange("scale", formatPercent, (value) => {
  spark.updateSettings({ scale: value });
});
bindRange("position-x", (value) => formatPosition(value / 100), (value) => {
  spark.updateSettings({ positionX: value / 100 });
});
bindRange("position-y", (value) => formatPosition(value / 100), (value) => {
  spark.updateSettings({ positionY: value / 100 });
});
bindRange("density", formatPercent, (value) => {
  spark.updateSettings({ density: value });
});
bindRange("cell-fill", formatPercent, (value) => {
  spark.updateSettings({ cellFill: value });
});
bindRange("dot-alpha", formatPercent, (value) => {
  spark.updateSettings({ dotAlpha: value });
});
bindRange("camera-depth", formatPercent, (value) => {
  spark.updateSettings({ cameraDepth: value });
});
bindRange("loop-pause", (value) => `${Math.round(value)}ms`, (value) => {
  spark.updateSettings({ loopPause: value });
});
bindRange("cycle-fade", (value) => `${Math.round(value)}ms`, (value) => {
  spark.updateSettings({ cycleFade: value });
});
bindRange("threshold", formatPercent, (value) => {
  spark.updateSettings({ threshold: value });
  window.clearTimeout(thresholdTimer);
  if (activeLogoFile) {
    thresholdTimer = window.setTimeout(() => {
      void applyLogoMask(activeLogoFile as File);
    }, 240);
  }
});

getInput("dot-grid").addEventListener("change", (event) => {
  spark.updateSettings({ showDots: (event.currentTarget as HTMLInputElement).checked });
});

getInput("auto-loop").addEventListener("change", (event) => {
  spark.updateSettings({ autoLoop: (event.currentTarget as HTMLInputElement).checked });
});

getInput("camera-motion").addEventListener("change", (event) => {
  spark.updateSettings({ cameraMotion: (event.currentTarget as HTMLInputElement).checked });
  spark.restart();
});

panelToggle?.addEventListener("click", () => setPanelOpen(true));
panelClose?.addEventListener("click", () => setPanelOpen(false));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    setPanelOpen(false);
  }
  if (event.key.toLowerCase() === "d" && !event.altKey && !event.ctrlKey && !event.metaKey) {
    const next = !panelToggle?.classList.contains("debug-visible");
    setDebugVisible(next);
  }
});

logoUpload?.addEventListener("change", () => {
  const file = logoUpload.files?.[0];
  if (!file) return;
  activeLogoFile = file;
  void applyLogoMask(file);
});

resetMask?.addEventListener("click", () => {
  activeLogoFile = null;
  if (logoUpload) {
    logoUpload.value = "";
  }
  const count = spark.resetMask();
  setStatus(`当前形状：卡皮巴拉，${count} 个格子`);
});

resetSettings?.addEventListener("click", () => {
  setRangeValue("speed", DEFAULT_SETTINGS.speed);
  setRangeValue("scale", DEFAULT_SETTINGS.scale);
  setRangeValue("position-x", DEFAULT_SETTINGS.positionX * 100);
  setRangeValue("position-y", DEFAULT_SETTINGS.positionY * 100);
  setRangeValue("density", DEFAULT_SETTINGS.density);
  setRangeValue("cell-fill", DEFAULT_SETTINGS.cellFill);
  setRangeValue("dot-alpha", DEFAULT_SETTINGS.dotAlpha);
  setRangeValue("camera-depth", DEFAULT_SETTINGS.cameraDepth);
  setRangeValue("loop-pause", DEFAULT_SETTINGS.loopPause);
  setRangeValue("cycle-fade", DEFAULT_SETTINGS.cycleFade);
  setRangeValue("threshold", DEFAULT_SETTINGS.threshold);
  setCheckboxValue("dot-grid", DEFAULT_SETTINGS.showDots);
  setCheckboxValue("auto-loop", DEFAULT_SETTINGS.autoLoop);
  setCheckboxValue("camera-motion", DEFAULT_SETTINGS.cameraMotion);
  spark.restart();
});

setDebugVisible(new URLSearchParams(window.location.search).get("debug") === "1");
setStatus(`当前形状：卡皮巴拉，${spark.getCellCount()} 个格子`);

window.addEventListener("beforeunload", () => spark.destroy());
