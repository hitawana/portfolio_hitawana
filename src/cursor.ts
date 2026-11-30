/* Cursor de pixel: a mesma linguagem do retrato, da sala (células de 4 px) e do efeito dos botões.
   - seta desenhada célula a célula (2 px por célula), tinta com contorno de papel; a ponta é o ponto do mouse, sem atraso;
   - sobre links e botões, a seta sai e entra um anel de pixels que cresce em 3 passos (e encolhe um passo ao pressionar);
   - sobre campos de texto, um I de pixels; o ponto é o meio da barra;
   - rastro numa grade de 4 px que envelhece em 4 passos de tom; no clique, 8 pixels saem em 8 direções;
   - sobre fundo escuro, tudo inverte.
   Só liga com mouse (pointer: fine) e com "reduzir movimento" desligado.
   Sem JavaScript, a classe .pencil-on nunca entra e o cursor nativo continua. */

const INTERACTIVE = 'a,button,summary,select,label[for],[data-cursor]'
const TEXT = 'input:not([type=submit],[type=button],[type=checkbox],[type=radio],[type=range]),textarea'

const CELL = 1 // px por célula dos sprites e do anel
const GRID = 2 // px por célula do rastro
const POOL = 48
const LIFE = 520
const STEP = LIFE / 4
const RING_STEPS = 3
const RING_R = 11 // raio final, em células
const RING_T = 60 // ms por passo

type Mode = 'arrow' | 'ring' | 'text'

/* Máscaras: X = tinta. O contorno de papel (1 célula) é calculado. */
const ARROW = [
  'X',
  'XX',
  'XXX',
  'XXXX',
  'XXXXX',
  'XXXXXX',
  'XXXXXXX',
  'XXXXXXXX',
  'XXXXXXXXX',
  'XXXXXXXXXX',
  'XXXXXX',
  'XXX.XXX',
  'XX..XXX',
  'X....XXX',
  '.....XXX',
  '......XXX',
  '......XX',
]
const IBEAM = [
  'XXX.XXX',
  '...X...',
  '...X...',
  '...X...',
  '...X...',
  '...X...',
  '...X...',
  '...X...',
  '...X...',
  '...X...',
  '...X...',
  '...X...',
  '...X...',
  '...X...',
  '...X...',
  'XXX.XXX',
]

export function canUsePencil() {
  return matchMedia('(pointer: fine)').matches && !matchMedia('(prefers-reduced-motion: reduce)').matches
}

/* Desenha uma máscara num canvas com 1 célula de margem para o contorno */
function sprite(mask: string[], ink: string, paper: string) {
  const h = mask.length
  const w = Math.max(...mask.map((r) => r.length))
  const on = (x: number, y: number) => mask[y]?.[x] === 'X'
  const c = document.createElement('canvas')
  c.width = (w + 2) * CELL
  c.height = (h + 2) * CELL
  const g = c.getContext('2d')!
  g.imageSmoothingEnabled = false
  for (let y = -1; y <= h; y++) {
    for (let x = -1; x <= w; x++) {
      let fill = ''
      if (on(x, y)) fill = ink
      else {
        for (let dy = -1; dy <= 1 && !fill; dy++) for (let dx = -1; dx <= 1; dx++) if (on(x + dx, y + dy)) { fill = paper; break }
      }
      if (fill) { g.fillStyle = fill; g.fillRect((x + 1) * CELL, (y + 1) * CELL, CELL, CELL) }
    }
  }
  return c
}

export function startPencil(): () => void {
  const root = document.documentElement

  const canvas = document.createElement('canvas')
  canvas.id = 'pencil-trail'
  canvas.setAttribute('aria-hidden', 'true')
  const dot = document.createElement('div') // anel
  dot.id = 'pencil-dot'
  dot.setAttribute('aria-hidden', 'true')
  const ringCv = document.createElement('canvas')
  ringCv.className = 'ring'
  const lbl = document.createElement('span')
  lbl.className = 'lbl'
  dot.append(ringCv, lbl)
  const pencil = document.createElement('div') // seta e I
  pencil.id = 'pencil-cursor'
  pencil.setAttribute('aria-hidden', 'true')
  document.body.append(canvas, dot, pencil)

  const ctx = canvas.getContext('2d')!
  const rctx = ringCv.getContext('2d')!
  const css = getComputedStyle(root)
  const tok = (n: string) => css.getPropertyValue(n).trim()
  const light = { ink: tok('--ink'), paper: tok('--paper'), tones: [tok('--ink'), tok('--ink-soft'), tok('--line-strong'), tok('--sand')] }
  const dark = { ink: tok('--on-inverse'), paper: tok('--inverse'), tones: [tok('--on-inverse'), tok('--sand'), tok('--line-strong'), tok('--ink-soft')] }
  const sprites = {
    light: { arrow: sprite(ARROW, light.ink, light.paper), text: sprite(IBEAM, light.ink, light.paper) },
    dark: { arrow: sprite(ARROW, dark.ink, dark.paper), text: sprite(IBEAM, dark.ink, dark.paper) },
  }
  // Pontos quentes, em px a partir do canto do sprite (já com a margem de 1 célula)
  const HOT = { arrow: [CELL, CELL], text: [CELL + 3 * CELL + CELL / 2, CELL + 8 * CELL] }

  let W = 0, H = 0
  const resize = () => {
    const r = Math.min(Math.max(1, Math.round(devicePixelRatio || 1)), 2)
    W = innerWidth
    H = innerHeight
    canvas.width = W * r
    canvas.height = H * r
    canvas.style.width = W + 'px'
    canvas.style.height = H + 'px'
    ctx.setTransform(r, 0, 0, r, 0, 0)
    ctx.imageSmoothingEnabled = false
    wake()
  }

  let px = -200, py = -200
  let mode: Mode = 'arrow'
  let onDark = false
  let lastCheck = 0
  let raf = 0
  let moved = false

  /* ---------- Contraste: texto claro embaixo = fundo escuro ---------- */
  const lum = new Map<string, boolean>()
  const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
  const isLight = (color: string) => {
    if (!lum.has(color)) {
      probe.clearRect(0, 0, 1, 1)
      probe.fillStyle = color
      probe.fillRect(0, 0, 1, 1)
      const [r, g, b] = probe.getImageData(0, 0, 1, 1).data
      lum.set(color, r * 0.299 + g * 0.587 + b * 0.114 > 150)
    }
    return lum.get(color)!
  }
  const onDarkAt = (x: number, y: number) => {
    const el = document.elementFromPoint(x, y)
    return !!el && isLight(getComputedStyle(el).color)
  }
  const pal = () => (onDark ? dark : light)

  /* ---------- Seta e I ---------- */
  let shown: HTMLCanvasElement | null = null
  const placeSprite = () => {
    const kind = mode === 'text' ? 'text' : 'arrow'
    const s = sprites[onDark ? 'dark' : 'light'][kind]
    if (s !== shown) { pencil.replaceChildren(s); shown = s }
    const [hx, hy] = HOT[kind]
    pencil.style.transform = `translate(${Math.round(px - hx)}px,${Math.round(py - hy)}px)`
  }

  /* ---------- Anel ---------- */
  let ringStep = 0 // 0 = fora; 1..3
  let ringTarget = 0
  let ringTimer = 0
  let ringMax = RING_R
  let pressed = false
  let ringHalf = 0
  const drawRing = () => {
    const { ink, paper } = pal()
    const R = Math.round((ringMax * ringStep) / RING_STEPS)
    const n = R + 2 // células de cada lado do centro
    ringHalf = n * CELL
    ringCv.width = ringCv.height = 2 * n * CELL
    rctx.clearRect(0, 0, ringCv.width, ringCv.height)
    if (ringStep === 0) return
    const put = (i: number, j: number, c: string) => { rctx.fillStyle = c; rctx.fillRect((i + n) * CELL, (j + n) * CELL, CELL, CELL) }
    const d = (i: number, j: number) => Math.hypot(i + 0.5, j + 0.5)
    const isRing = (i: number, j: number) => Math.abs(d(i, j) - R) < 0.5
    for (let j = -n; j < n; j++) {
      for (let i = -n; i < n; i++) {
        if (isRing(i, j)) put(i, j, ink)
        else {
          let near = false
          for (let dj = -1; dj <= 1 && !near; dj++) for (let di = -1; di <= 1; di++) if (isRing(i + di, j + dj)) { near = true; break }
          if (near) put(i, j, paper)
        }
      }
    }
    if (!lbl.textContent) {
      // ponto 2x2 no clique, com halo
      for (let j = -2; j < 2; j++) for (let i = -2; i < 2; i++) put(i, j, i >= -1 && i < 1 && j >= -1 && j < 1 ? ink : paper)
    }
  }
  const placeRing = () => { dot.style.transform = `translate(${Math.round(px - ringHalf)}px,${Math.round(py - ringHalf)}px)` }
  const stepRing = () => {
    ringTimer = 0
    if (ringStep === ringTarget) return
    ringStep += ringStep < ringTarget ? 1 : -1
    drawRing()
    placeRing()
    dot.classList.toggle('hover', ringStep > 0)
    pencil.classList.toggle('perched', ringStep > 0 || mode === 'ring')
    if (ringStep !== ringTarget) ringTimer = window.setTimeout(stepRing, RING_T)
  }
  const setRingTarget = (t: number) => {
    ringTarget = t
    if (!ringTimer) stepRing()
  }
  const ringGoal = () => (mode === 'ring' ? (pressed ? RING_STEPS - 1 : RING_STEPS) : 0)

  /* ---------- Rastro ---------- */
  type P = { x: number; y: number; dx: number; dy: number; t: number; burst: boolean; live: boolean }
  const pool: P[] = Array.from({ length: POOL }, () => ({ x: 0, y: 0, dx: 0, dy: 0, t: 0, burst: false, live: false }))
  let next = 0
  const DIRS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]]
  const spawn = (cx: number, cy: number, t: number, dir: number[], burst: boolean) => {
    const p = pool[next]
    next = (next + 1) % POOL
    p.x = cx; p.y = cy; p.dx = dir[0]; p.dy = dir[1]; p.t = t; p.burst = burst; p.live = true
  }
  let lcx = NaN, lcy = NaN
  const trailTo = (x: number, y: number, t: number) => {
    const cx = Math.floor(x / GRID), cy = Math.floor(y / GRID)
    if (Number.isNaN(lcx)) { lcx = cx; lcy = cy; return }
    if (cx === lcx && cy === lcy) return
    // Bresenham: uma célula por célula atravessada, sem buracos
    let x0 = lcx, y0 = lcy
    const ddx = Math.abs(cx - x0), ddy = -Math.abs(cy - y0)
    const sx = x0 < cx ? 1 : -1, sy = y0 < cy ? 1 : -1
    let err = ddx + ddy
    let guard = 0
    while (!(x0 === cx && y0 === cy) && guard++ < POOL) {
      const e2 = 2 * err
      if (e2 >= ddy) { err += ddy; x0 += sx }
      if (e2 <= ddx) { err += ddx; y0 += sy }
      spawn(x0, y0, t, DIRS[(Math.random() * 8) | 0], false)
    }
    lcx = cx; lcy = cy
  }

  function frame(t: number) {
    raf = 0
    ctx.clearRect(0, 0, W, H)
    const { tones } = pal()
    let alive = 0
    for (const p of pool) {
      if (!p.live) continue
      const age = t - p.t
      if (age >= LIFE) { p.live = false; continue }
      alive++
      const s = Math.min(3, Math.floor(age / STEP))
      const size = s < 2 ? 2 : 1
      const off = p.burst ? s + 1 : s >= 2 ? 1 : 0
      const x = (p.x + p.dx * off) * GRID + (GRID - size) / 2
      const y = (p.y + p.dy * off) * GRID + (GRID - size) / 2
      ctx.fillStyle = tones[s]
      ctx.fillRect(x | 0, y | 0, size, size)
    }
    // Para de desenhar quando o ponteiro está parado e não há pixels vivos
    if (alive || moved) raf = requestAnimationFrame(frame)
    moved = false
  }
  function wake() {
    moved = true
    if (!raf) raf = requestAnimationFrame(frame)
  }

  /* ---------- Eventos ---------- */
  const checkDark = (t: number) => {
    if (t - lastCheck < 120) return
    lastCheck = t
    const d = onDarkAt(px, py)
    if (d !== onDark) {
      onDark = d
      dot.classList.toggle('on-dark', d)
      drawRing()
    }
  }
  const onMove = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return
    px = e.clientX
    py = e.clientY
    checkDark(e.timeStamp)
    placeSprite()
    placeRing()
    trailTo(px, py, performance.now())
    wake()
  }
  const onOver = (e: PointerEvent) => {
    const t = e.target as Element
    let text = ''
    if (t.closest(TEXT)) mode = 'text'
    else {
      const hit = t.closest(INTERACTIVE) as HTMLElement | null
      mode = hit ? 'ring' : 'arrow'
      text = hit?.dataset.cursor ?? ''
    }
    if (text !== lbl.textContent) {
      lbl.textContent = text
      dot.classList.toggle('label', !!text)
      // com rótulo, o anel cresce até caber o texto
      ringMax = text ? Math.max(RING_R, Math.ceil((lbl.offsetWidth / 2 + 6) / CELL)) : RING_R
      drawRing()
    }
    dot.classList.toggle('text', mode === 'text')
    pencil.classList.toggle('perched', mode === 'ring' || ringStep > 0)
    placeSprite()
    setRingTarget(ringGoal())
  }
  const onDown = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return
    pressed = true
    dot.classList.add('press')
    setRingTarget(ringGoal())
    const t = performance.now()
    const cx = Math.floor(px / GRID), cy = Math.floor(py / GRID)
    for (const d of DIRS) spawn(cx, cy, t, d, true)
    wake()
  }
  const onUp = () => {
    pressed = false
    dot.classList.remove('press')
    setRingTarget(ringGoal())
  }
  const onLeave = () => { dot.style.opacity = '0'; pencil.style.opacity = '0' }
  const onEnter = () => { dot.style.opacity = ''; pencil.style.opacity = '' }

  addEventListener('pointermove', onMove, { passive: true })
  document.addEventListener('pointerover', onOver)
  addEventListener('pointerdown', onDown)
  addEventListener('pointerup', onUp)
  addEventListener('resize', resize)
  root.addEventListener('mouseleave', onLeave)
  root.addEventListener('mouseenter', onEnter)

  root.classList.add('pencil-on')
  resize()
  drawRing()
  placeSprite()

  return () => {
    cancelAnimationFrame(raf)
    clearTimeout(ringTimer)
    removeEventListener('pointermove', onMove)
    document.removeEventListener('pointerover', onOver)
    removeEventListener('pointerdown', onDown)
    removeEventListener('pointerup', onUp)
    removeEventListener('resize', resize)
    root.removeEventListener('mouseleave', onLeave)
    root.removeEventListener('mouseenter', onEnter)
    root.classList.remove('pencil-on')
    canvas.remove()
    dot.remove()
    pencil.remove()
  }
}
