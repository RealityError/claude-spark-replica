import "./styles.css";

const GRID = 19;
const CENTER = 9;
const DEFAULT_STEP_MS = 450;
const DEFAULT_MOVE_MS = 540;
const DEFAULT_CELL_REVEAL_MS = 700;
const DEFAULT_CELL_SOLID_MS = 2300;
const DEFAULT_AGENT_FADE_MS = 350;
const REBASE_RECURSIVE_LAYER = 4;

const CLAY_COLORS = ["#d97757", "#e08b6e", "#dd8263", "#e29478", "#d17a60", "#e6a085"];
const SOLID_COLORS = ["#ce6c4c", "#c9694c", "#d17052", "#cb6b4e", "#d77a5d"];

type Cell = {
  x: number;
  y: number;
  index: number;
  distance: number;
};

type Agent = {
  index: number;
  previousIndex: number;
  since: number;
  bornAt: number;
  dieAt: number;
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
  threshold: number;
  showDots: boolean;
  autoLoop: boolean;
  cameraMotion: boolean;
};

const DEFAULT_SETTINGS: SparkSettings = {
  speed: 1,
  scale: 1.04,
  positionX: 0.67,
  positionY: 0.49,
  density: 0.95,
  cellFill: 0.78,
  dotAlpha: 0.82,
  cameraDepth: 0.72,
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

function createCanvas(size: number) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  return canvas;
}

function rowsToCells(rows: string[]) {
  const cells: Cell[] = [];

  rows.forEach((row, y) => {
    [...row.padEnd(GRID, ".").slice(0, GRID)].forEach((char, x) => {
      if (char === "#") {
        cells.push({
          x,
          y,
          index: y * GRID + x,
          distance: Math.hypot(x - CENTER, y - CENTER),
        });
      }
    });
  });

  return normalizeCells(cells);
}

function normalizeCells(cells: Cell[]) {
  const deduped = new Map<number, Cell>();
  for (const cell of cells) {
    if (cell.x >= 0 && cell.x < GRID && cell.y >= 0 && cell.y < GRID) {
      deduped.set(cell.index, {
        ...cell,
        distance: Math.hypot(cell.x - CENTER, cell.y - CENTER),
      });
    }
  }
  return [...deduped.values()].sort((a, b) => a.distance - b.distance || a.index - b.index);
}

function createHeroSparkMask() {
  return rowsToCells([
    "...................",
    ".............#.....",
    "............###....",
    "............###....",
    "..........######...",
    ".........#######...",
    "........#########..",
    "......############.",
    ".....#############.",
    "....##############.",
    ".....############..",
    "......###########..",
    ".......########....",
    ".....########......",
    "....#######........",
    "...######..........",
    "..#####............",
    "...###.............",
    "....#..............",
    "...................",
  ]);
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

function drawPixelCell(seed: number, frame: number) {
  const rng = mulberry32(seed * 6301 + frame * 191 + 83077);
  const canvas = createCanvas(160);
  const context = canvas.getContext("2d");
  if (!context) return canvas;

  const progress = (frame + 1) / 8;
  const pixels: Array<{ x: number; y: number; score: number }> = [];

  for (let y = 0; y < 12; y += 1) {
    for (let x = 0; x < 12; x += 1) {
      const dx = x - 5.5;
      const dy = y - 5.5;
      const score = Math.hypot(dx, dy) / 8 + rng() * 0.42;
      pixels.push({ x, y, score });
    }
  }

  pixels.sort((a, b) => a.score - b.score);
  const count = Math.floor(pixels.length * easeInOut(progress));
  context.globalAlpha = 0.82;
  context.fillStyle = CLAY_COLORS[seed % CLAY_COLORS.length];

  for (let i = 0; i < count; i += 1) {
    const pixel = pixels[i];
    const size = 9 + rng() * 4;
    context.fillRect(17 + pixel.x * 10.6, 18 + pixel.y * 10.4, size, size);
  }

  context.globalCompositeOperation = "destination-in";
  roundRect(context, 10, 10, 140, 140, 31);
  context.fillStyle = "#000";
  context.fill();
  context.globalCompositeOperation = "source-over";

  return canvas;
}

class CellularSpark {
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D;
  private readonly cellTextures = Array.from({ length: 12 }, (_, index) => drawSolidCell(index + 1));
  private readonly pixelTextures = Array.from({ length: 12 }, (_, index) =>
    Array.from({ length: 8 }, (_, frame) => drawPixelCell(index + 1, frame)),
  );
  private readonly resizeObserver: ResizeObserver;
  private readonly intersectionObserver: IntersectionObserver;
  private readonly reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  private settings: SparkSettings = { ...DEFAULT_SETTINGS };
  private cells = createHeroSparkMask();
  private cellSet = new Set(this.cells.map((cell) => cell.index));
  private neighbors = buildNeighbors(this.cells);
  private startIndex = this.findStartIndex(this.cells);
  private motifTexture = this.createMotifTexture(this.cells);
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
      this.motifTexture = this.createMotifTexture(this.cells);
    }
    this.resize();
    this.render(performance.now());
  }

  setMask(cells: Cell[]) {
    const normalized = normalizeCells(cells);
    if (!normalized.length) return;
    this.cells = normalized;
    this.cellSet = new Set(this.cells.map((cell) => cell.index));
    this.neighbors = buildNeighbors(this.cells);
    this.startIndex = this.findStartIndex(this.cells);
    this.motifTexture = this.createMotifTexture(this.cells);
    this.restart();
  }

  resetMask() {
    this.setMask(createHeroSparkMask());
    return this.cells.length;
  }

  getCellCount() {
    return this.cells.length;
  }

  async useLogo(file: File, threshold: number) {
    const cells = await createMaskFromImageFile(file, threshold);
    this.setMask(cells);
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

  private createMotifTexture(cells: Cell[]) {
    const canvas = createCanvas(608);
    const context = canvas.getContext("2d");
    if (!context) return canvas;

    const pitch = 608 / GRID;
    const size = pitch * this.settings.cellFill;
    const offset = (pitch - size) / 2;
    for (const cell of cells) {
      context.drawImage(
        this.cellTextures[cell.index % this.cellTextures.length],
        cell.x * pitch + offset,
        cell.y * pitch + offset,
        size,
        size,
      );
    }
    context.globalCompositeOperation = "destination-in";
    context.fillStyle = "#000";
    roundRect(context, 0, 0, 608, 608, 96);
    context.fill();
    context.globalCompositeOperation = "source-over";
    return canvas;
  }

  private createSimulation(now: number, cycle: number): Simulation {
    return {
      cells: new Map(),
      agents: [
        {
          index: this.startIndex,
          previousIndex: this.startIndex,
          since: now,
          bornAt: now,
          dieAt: 0,
        },
      ],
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
      ? 0.64 * Math.min(width * 0.64, height)
      : 0.61 * Math.min(width, height * 0.74);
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
    const loopPause = 650 / this.settings.speed;

    if (simulation.doneAt && time - simulation.doneAt > loopPause && this.settings.cameraMotion) {
      this.advanceCycle(time);
      return;
    }

    if (
      simulation.doneAt &&
      this.settings.autoLoop &&
      time - simulation.doneAt > loopPause &&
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
      if (simulation.cells.size >= this.cells.length && liveCount === 0) {
        simulation.doneAt = tickTime;
      }
    }
  }

  private advanceCycle(time: number) {
    let nextCycle = this.simulation.cycle + 1;
    if (nextCycle >= REBASE_RECURSIVE_LAYER) {
      const unit = Math.log(GRID / this.settings.cellFill);
      nextCycle -= 1;
      this.zoomPosition -= unit;
    }
    this.rng = mulberry32((0xc1a0de + Math.floor(time) + nextCycle * 9011) >>> 0);
    this.simulation = this.createSimulation(time, nextCycle);
  }

  private updateRecursiveLens(time: number) {
    const target = this.getZoomTarget();
    const deltaMs = Math.min(50, Math.max(0, time - (this.lastFrameTime || time)));
    this.lastFrameTime = time;
    const step = deltaMs / 1000;
    const stiffness = 9.5 * this.settings.cameraDepth;
    const damping = 7.6;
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
    const progress = this.simulation.cells.size / Math.max(1, this.cells.length);
    const completed = this.simulation.doneAt ? 0.92 : -0.04 + 0.26 * progress;
    return (this.simulation.cycle + completed) * Math.log(GRID / this.settings.cellFill);
  }

  private spawnAgents(tickTime: number, occupied: Set<number>) {
    const simulation = this.simulation;
    const liveCount = simulation.agents.filter((agent) => !agent.dieAt).length;
    const progress = simulation.cells.size / this.cells.length;
    const maxAgents = Math.round(26 * this.settings.density);
    const target = Math.min(
      maxAgents,
      Math.max(1, Math.floor(2 + progress * 22 * this.settings.density + simulation.ticks / 6)),
    );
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
  }

  private updateRenderScale() {
    const renderSize =
      this.geometry.baseSize *
      this.settings.scale *
      Math.exp((this.simulation.cycle || 0) * Math.log(GRID / this.settings.cellFill) - this.zoomPosition);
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

    dot(Math.max(28, pitch), 0.28);
    dot(Math.max(4, (pitch * this.settings.cellFill) / GRID), 0.14);
  }

  private drawCells(time: number) {
    const { cellSize } = this.geometry;
    const revealMs = DEFAULT_CELL_REVEAL_MS / this.settings.speed;
    const solidMs = DEFAULT_CELL_SOLID_MS / this.settings.speed;

    for (const [index, bornAt] of this.simulation.cells) {
      if (!this.cellSet.has(index)) continue;
      const age = time - bornAt;
      const [x, y] = this.cellToPosition(index);
      const variant = index % this.cellTextures.length;

      if (age < revealMs) {
        const frame = Math.max(0, Math.min(7, Math.floor((age / revealMs) * 8)));
        this.context.globalAlpha = 0.46 + 0.54 * easeOutCubic(age / revealMs);
        this.context.drawImage(
          this.pixelTextures[variant][frame],
          x - cellSize / 2,
          y - cellSize / 2,
          cellSize,
          cellSize,
        );
        this.context.globalAlpha = 1;
        continue;
      }

      const solidAlpha = easeInOut((age - revealMs) / (solidMs - revealMs));
      if (solidAlpha < 1) {
        this.context.globalAlpha = 1 - solidAlpha;
        this.context.drawImage(
          this.pixelTextures[variant][7],
          x - cellSize / 2,
          y - cellSize / 2,
          cellSize,
          cellSize,
        );
      }
      this.context.globalAlpha = solidAlpha;
      this.context.drawImage(
        this.cellTextures[variant],
        x - cellSize / 2,
        y - cellSize / 2,
        cellSize,
        cellSize,
      );
      this.context.globalAlpha = 1;
    }
  }

  private drawAgents(time: number) {
    const { cellSize } = this.geometry;
    const size = cellSize * 1.3;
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
      const alpha = clamp(0.84 * bornAlpha * dieAlpha);

      if (alpha <= 0.01) continue;
      this.context.globalAlpha = alpha;
      this.context.drawImage(
        this.motifTexture,
        x - size / 2,
        y - size / 2,
        size,
        size,
      );
      this.context.globalAlpha = 1;
    }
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
  setStatus(`当前形状：Hero Spark，${count} 个格子`);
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
  setRangeValue("threshold", DEFAULT_SETTINGS.threshold);
  setCheckboxValue("dot-grid", DEFAULT_SETTINGS.showDots);
  setCheckboxValue("auto-loop", DEFAULT_SETTINGS.autoLoop);
  setCheckboxValue("camera-motion", DEFAULT_SETTINGS.cameraMotion);
  spark.restart();
});

setDebugVisible(new URLSearchParams(window.location.search).get("debug") === "1");
setStatus(`当前形状：Hero Spark，${spark.getCellCount()} 个格子`);

window.addEventListener("beforeunload", () => spark.destroy());
