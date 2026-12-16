const STORAGE_KEY = "about-hryak-physics";

const GRAVITY = 2000;
const FLOOR_RESTITUTION = 0.72;
const WALL_RESTITUTION = 0.78;
const CEILING_RESTITUTION = 0.7;
const FLOOR_FRICTION = 1.6;
const SETTLE_BOUNCE_SPEED = 90;
const SETTLE_HORIZONTAL_SPEED = 14;
const MAX_THROW_SPEED = 2400;
const MAX_DELTA = 1 / 30;

interface Ball {
    el: HTMLImageElement;
    w: number;
    h: number;
    x: number;
    y: number;
    vx: number;
    vy: number;
    angle: number;
    last: number;
    resting: boolean;
}

interface DragSample {
    x: number;
    y: number;
    t: number;
}

interface DragState {
    pointerId: number;
    offsetX: number;
    offsetY: number;
    prevX: number;
    samples: DragSample[];
}

let ball: Ball | null = null;
let rafId = 0;
let drag: DragState | null = null;

function clamp(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value));
}

function isStoredOn(): boolean {
    try {
        return localStorage.getItem(STORAGE_KEY) === "1";
    } catch {
        return false;
    }
}

function store(on: boolean) {
    try {
        if (on) localStorage.setItem(STORAGE_KEY, "1");
        else localStorage.removeItem(STORAGE_KEY);
    } catch {}
}

function getConfig() {
    const body = document.body;
    const src = body.dataset.hryakSrc;
    if (!src) return null;
    const width = Number(body.dataset.hryakWidth) || 341;
    const height = Number(body.dataset.hryakHeight) || 354;
    return { src, aspect: height / width };
}

function render() {
    if (!ball) return;
    ball.el.style.transform = `translate3d(${ball.x.toFixed(2)}px, ${ball.y.toFixed(2)}px, 0) rotate(${ball.angle.toFixed(2)}deg)`;
}

function stopRaf() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
}

function startLoop() {
    if (!ball || rafId || drag) return;
    ball.last = performance.now();
    rafId = requestAnimationFrame(step);
}

function pruneSamples(samples: DragSample[], now: number) {
    while (samples.length > 2 && now - samples[0].t > 90) samples.shift();
}

function handlePointerDown(event: PointerEvent) {
    if (!ball || (event.pointerType === "mouse" && event.button !== 0)) return;
    event.preventDefault();
    stopRaf();

    const rect = ball.el.getBoundingClientRect();
    const now = performance.now();
    drag = {
        pointerId: event.pointerId,
        offsetX: event.clientX - rect.left,
        offsetY: event.clientY - rect.top,
        prevX: event.clientX,
        samples: [{ x: event.clientX, y: event.clientY, t: now }],
    };
    ball.vx = 0;
    ball.vy = 0;
    ball.resting = false;
    ball.el.setPointerCapture(event.pointerId);
    ball.el.style.cursor = "grabbing";
}

function handlePointerMove(event: PointerEvent) {
    if (!ball || !drag || event.pointerId !== drag.pointerId) return;
    event.preventDefault();

    const now = performance.now();
    const maxX = Math.max(0, window.innerWidth - ball.w);
    const maxY = Math.max(0, window.innerHeight - ball.h);
    ball.x = clamp(event.clientX - drag.offsetX, 0, maxX);
    ball.y = clamp(event.clientY - drag.offsetY, 0, maxY);
    ball.angle += (event.clientX - drag.prevX) * 0.35;
    drag.prevX = event.clientX;
    drag.samples.push({ x: event.clientX, y: event.clientY, t: now });
    pruneSamples(drag.samples, now);
    render();
}

function endDrag(event: PointerEvent, allowThrow: boolean) {
    if (!ball || !drag || event.pointerId !== drag.pointerId) return;

    const now = performance.now();
    const samples = drag.samples;
    pruneSamples(samples, now);

    let vx = 0;
    let vy = 0;
    if (allowThrow && samples.length >= 2) {
        const first = samples[0];
        const last = samples[samples.length - 1];
        const dt = (last.t - first.t) / 1000;
        if (dt > 0.008 && now - last.t < 100) {
            vx = (last.x - first.x) / dt;
            vy = (last.y - first.y) / dt;
            const speed = Math.hypot(vx, vy);
            if (speed > MAX_THROW_SPEED) {
                vx *= MAX_THROW_SPEED / speed;
                vy *= MAX_THROW_SPEED / speed;
            }
        }
    }

    drag = null;
    try {
        ball.el.releasePointerCapture(event.pointerId);
    } catch {}
    ball.el.style.cursor = "grab";
    ball.vx = vx;
    ball.vy = vy;
    ball.resting = false;
    ball.last = now;
    startLoop();
}

function handlePointerUp(event: PointerEvent) {
    endDrag(event, true);
}

function handlePointerCancel(event: PointerEvent) {
    endDrag(event, false);
}

function createBall(src: string, aspect: number, spawnX?: number, spawnY?: number): Ball {
    const minSide = Math.min(window.innerWidth, window.innerHeight);
    const w = Math.min(120, Math.max(64, Math.round(minSide * 0.15)));
    const h = Math.round(w * aspect);

    const el = document.createElement("img");
    el.src = src;
    el.alt = "";
    el.draggable = false;
    el.setAttribute("aria-hidden", "true");
    el.style.cssText = [
        "position: fixed",
        "left: 0",
        "top: 0",
        `width: ${w}px`,
        `height: ${h}px`,
        "pointer-events: auto",
        "cursor: grab",
        "touch-action: none",
        "user-select: none",
        "-webkit-user-drag: none",
        "z-index: 70",
        "will-change: transform",
        "transform-origin: center",
        "filter: drop-shadow(0 8px 16px rgba(0, 0, 0, 0.25))",
    ].join(";");

    el.addEventListener("pointerdown", handlePointerDown);
    el.addEventListener("pointermove", handlePointerMove);
    el.addEventListener("pointerup", handlePointerUp);
    el.addEventListener("pointercancel", handlePointerCancel);

    const linkRect = document.querySelector<HTMLElement>(".name-link")?.getBoundingClientRect();
    const originX = spawnX ?? (linkRect ? linkRect.left + linkRect.width / 2 : window.innerWidth / 2);
    const originY = spawnY ?? (linkRect ? linkRect.top + linkRect.height / 2 : window.innerHeight / 2);
    const maxX = Math.max(0, window.innerWidth - w);
    const maxY = Math.max(0, window.innerHeight - h);
    const dir = Math.random() < 0.5 ? -1 : 1;

    return {
        el,
        w,
        h,
        x: clamp(originX - w / 2, 0, maxX),
        y: clamp(originY - h / 2, 0, maxY),
        vx: dir * (200 + Math.random() * 260),
        vy: -(650 + Math.random() * 350),
        angle: 0,
        last: performance.now(),
        resting: false,
    };
}

function step(now: number) {
    if (!ball || drag) {
        rafId = 0;
        return;
    }

    const dt = Math.min(Math.max((now - ball.last) / 1000, 0), MAX_DELTA);
    ball.last = now;

    const maxX = Math.max(0, window.innerWidth - ball.w);
    const maxY = Math.max(0, window.innerHeight - ball.h);

    ball.vy += GRAVITY * dt;
    ball.x += ball.vx * dt;
    ball.y += ball.vy * dt;

    if (ball.x <= 0) {
        ball.x = 0;
        if (ball.vx < 0) ball.vx = -ball.vx * WALL_RESTITUTION;
    } else if (ball.x >= maxX) {
        ball.x = maxX;
        if (ball.vx > 0) ball.vx = -ball.vx * WALL_RESTITUTION;
    }

    if (ball.y <= 0) {
        ball.y = 0;
        if (ball.vy < 0) ball.vy = -ball.vy * CEILING_RESTITUTION;
    }

    let onFloor = false;
    if (ball.y >= maxY) {
        ball.y = maxY;
        onFloor = true;
        if (ball.vy > 0) {
            const bounce = ball.vy * FLOOR_RESTITUTION;
            ball.vy = bounce >= SETTLE_BOUNCE_SPEED ? -bounce : 0;
            ball.vx *= 0.9;
        }
    }

    if (onFloor) {
        ball.vx *= Math.exp(-FLOOR_FRICTION * dt);
        if (Math.abs(ball.vx) < SETTLE_HORIZONTAL_SPEED) ball.vx = 0;
        if (ball.vy === 0 && ball.vx === 0) {
            ball.resting = true;
            render();
            rafId = 0;
            return;
        }
    }

    ball.angle += (ball.vx / 8) * dt;
    render();
    rafId = requestAnimationFrame(step);
}

function removeBall() {
    stopRaf();
    drag = null;
    ball?.el.remove();
    ball = null;
}

function sync() {
    const config = getConfig();
    if (!config || !isStoredOn()) {
        removeBall();
        return;
    }

    if (!ball) {
        ball = createBall(config.src, config.aspect);
        document.body.appendChild(ball.el);
        render();
        startLoop();
        return;
    }

    if (!ball.el.isConnected) {
        document.body.appendChild(ball.el);
        render();
        if (!ball.resting) startLoop();
    }
}

function handleBeforeSwap() {
    drag = null;
    stopRaf();
    if (ball) {
        ball.el.style.cursor = "grab";
        ball.el.remove();
    }
}

function handleResize() {
    if (!ball) return;
    const maxX = Math.max(0, window.innerWidth - ball.w);
    const maxY = Math.max(0, window.innerHeight - ball.h);
    ball.x = clamp(ball.x, 0, maxX);
    ball.y = ball.resting ? maxY : clamp(ball.y, 0, maxY);
    render();
}

function handleClick(event: MouseEvent) {
    const link = (event.target as Element | null)?.closest<HTMLElement>(".name-link");
    if (!link) return;
    // Let keyboard activation and modifier/middle clicks keep the normal link behavior.
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.detail === 0) {
        return;
    }
    event.preventDefault();

    if (ball) {
        store(false);
        removeBall();
        return;
    }

    store(true);
    const config = getConfig();
    if (!config) return;
    ball = createBall(config.src, config.aspect, event.clientX, event.clientY);
    document.body.appendChild(ball.el);
    render();
    startLoop();
}

export function installHryakPhysics() {
    const state = window as unknown as { __hryakPhysicsInstalled?: boolean };
    if (state.__hryakPhysicsInstalled) return;
    state.__hryakPhysicsInstalled = true;

    document.addEventListener("click", handleClick);
    document.addEventListener("astro:page-load", sync);
    document.addEventListener("astro:before-swap", handleBeforeSwap);
    window.addEventListener("resize", handleResize);

    sync();
}
