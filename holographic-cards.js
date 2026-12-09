const VGPU_URL = 'https://cdn.jsdelivr.net/npm/vgpu@0.6.0/+esm';
const WGSL_PREPARE_URL = 'https://cdn.jsdelivr.net/npm/@vgpu/wgsl@0.6.0/prepare/+esm';

const HOLOGRAPHIC_WGSL = /* wgsl */ `
struct Params {
  resolution: vec2f,
  tilt: vec2f,
  pointer: vec2f,
  hover: f32,
  time: f32,
  theme: f32,
  dpr: f32,
  variant: f32,
}

@group(0) @binding(0) var<uniform> params: Params;

fn roundedBox(p: vec2f, halfSize: vec2f, radius: f32) -> f32 {
  let q = abs(p) - halfSize + radius;
  return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - radius;
}

fn rainbowSpectrum(phase: f32) -> vec3f {
  return vec3f(0.54, 0.54, 0.58) + vec3f(0.46, 0.46, 0.42)
    * cos(6.2831853 * (phase + vec3f(0.0, 0.33, 0.67)));
}

@fragment
fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let resolution = max(params.resolution, vec2f(1.0));
  let dpr = max(params.dpr, 1.0);
  let hover = clamp(params.hover, 0.0, 1.0);
  let isLight = clamp(params.theme, 0.0, 1.0);

  // Pixel-accurate rounded border matching CSS border-radius: 12px.
  let pPx = (uv - 0.5) * resolution;
  let borderInset = 1.5 * dpr;
  let halfPx = max(resolution * 0.5 - vec2f(borderInset), vec2f(1.0));
  let radiusPx = max(12.0 * dpr - borderInset, 1.0);
  let edgeDist = roundedBox(pPx, halfPx, radiusPx);

  // Normalized coordinates [-1, 1] across the card for light & rainbow phase.
  let pNorm = (uv - 0.5) * 2.0;
  let pointerNorm = params.pointer;
  let delta = pNorm - pointerNorm;

  // Rainbow color sweeping smoothly around the card border + reactive to cursor & 3D tilt.
  let angle = atan2(pNorm.y, pNorm.x) / 6.2831853;
  let tiltShift = params.tilt.x * 0.85 - params.tilt.y * 0.65;
  let rainbowPhase = angle + params.time * 0.28 + tiltShift + (pNorm.x - pNorm.y) * 0.14;
  let rainbow = rainbowSpectrum(rainbowPhase);

  // variant: 0 = project card (softer glow), 1 = skill card (medium glow).
  let isSkill = clamp(params.variant, 0.0, 1.0);

  // Cursor proximity boost along the border.
  let cursorProximity = exp(-dot(delta, delta) * 1.45);
  let borderCore = 1.0 - smoothstep(mix(0.5, 0.55, isSkill) * dpr, mix(1.8, 2.0, isSkill) * dpr, abs(edgeDist));
  let innerGlow = exp(-max(-edgeDist, 0.0) / (mix(10.0, 12.5, isSkill) * dpr)) * step(edgeDist, 0.5 * dpr);
  let outerSoft = exp(-max(edgeDist, 0.0) / (mix(2.0, 2.25, isSkill) * dpr)) * step(-0.5 * dpr, edgeDist);

  // Clean, subtle specular surface sheen following the floating mouse position (no fractal).
  let sweep = delta.x * 0.65 + delta.y * 0.55;
  let lightBand = exp(-(sweep * sweep) / 0.14);
  let spotlight = exp(-dot(delta, delta) * 1.9);
  let surfaceSheen = (spotlight * mix(0.045, 0.065, isSkill) + lightBand * spotlight * mix(0.035, 0.05, isSkill)) * hover * mix(1.0, mix(0.55, 0.6, isSkill), isLight);

  let coreWeight = mix(0.58, 0.715, isSkill) + mix(0.22, 0.285, isSkill) * cursorProximity;
  let innerWeight = mix(0.14, 0.21, isSkill) + mix(0.12, 0.185, isSkill) * cursorProximity;
  let outerWeight = mix(0.18, 0.265, isSkill);
  let borderIntensity = hover * (borderCore * coreWeight + innerGlow * innerWeight + outerSoft * outerWeight);
  let sheenColor = mix(rainbow, vec3f(0.92, 0.96, 1.0), 0.35);

  let rgb = rainbow * (borderCore * mix(0.85, 0.975, isSkill) + innerGlow * mix(0.65, 0.775, isSkill) + outerSoft * mix(0.7, 0.825, isSkill)) + sheenColor * mix(0.55, 0.7, isSkill);
  let alpha = clamp(borderIntensity + surfaceSheen * (1.0 - step(0.0, edgeDist)), 0.0, mix(0.72, 0.82, isSkill));

  // Keep rainbow border crisp on light theme without overpowering card content.
  let finalRgb = mix(rgb, rainbow * mix(0.9, 0.975, isSkill), isLight * 0.45);
  return vec4f(finalRgb * alpha, alpha);
}
`;

function wrapCardStage(card, variant) {
    if (card.querySelector(':scope > .holo-stage')) {
        return card.querySelector(':scope > .holo-stage');
    }

    const stage = document.createElement('div');
    stage.className = 'holo-stage';

    const existingNodes = Array.from(card.childNodes);
    existingNodes.forEach(node => stage.appendChild(node));

    const fallbackBorder = document.createElement('div');
    fallbackBorder.className = 'holo-border-fallback';
    fallbackBorder.setAttribute('aria-hidden', 'true');

    const fallbackSheen = document.createElement('div');
    fallbackSheen.className = 'holo-sheen-fallback';
    fallbackSheen.setAttribute('aria-hidden', 'true');

    const canvas = document.createElement('canvas');
    canvas.className = 'holo-canvas';
    canvas.setAttribute('aria-hidden', 'true');

    stage.appendChild(fallbackBorder);
    stage.appendChild(fallbackSheen);
    stage.appendChild(canvas);
    card.appendChild(stage);
    card.classList.add('holo-card');
    card.dataset.holoVariant = String(variant);

    return stage;
}

function setupCardInteraction(card, stage, state, reducedMotion) {
    const updatePointer = (clientX, clientY) => {
        const rect = stage.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
            return;
        }

        const nx = ((clientX - rect.left) / rect.width - 0.5) * 2;
        const ny = ((clientY - rect.top) / rect.height - 0.5) * 2;

        state.pointerX = Math.max(-1.2, Math.min(1.2, nx));
        state.pointerY = Math.max(-1.2, Math.min(1.2, ny));
        state.targetHover = 1;
    };

    const onPointerMove = (e) => {
        if (!e.isPrimary) return;
        updatePointer(e.clientX, e.clientY);
    };

    const onPointerEnter = (e) => {
        if (!e.isPrimary) return;
        updatePointer(e.clientX, e.clientY);
    };

    const onPointerLeave = () => {
        state.targetHover = 0;
    };

    const onPointerUp = (e) => {
        if (e.pointerType !== 'mouse') {
            state.targetHover = 0;
        }
    };

    const onFocusIn = () => {
        state.targetHover = 1;
    };

    const onFocusOut = (e) => {
        if (!card.contains(e.relatedTarget)) {
            state.targetHover = 0;
        }
    };

    card.addEventListener('pointerenter', onPointerEnter, { passive: true });
    card.addEventListener('pointermove', onPointerMove, { passive: true });
    card.addEventListener('pointerdown', onPointerMove, { passive: true });
    card.addEventListener('pointerleave', onPointerLeave);
    card.addEventListener('pointercancel', onPointerLeave);
    card.addEventListener('pointerup', onPointerUp);
    card.addEventListener('focusin', onFocusIn);
    card.addEventListener('focusout', onFocusOut);

    return (dt) => {
        const isReduced = reducedMotion.matches;
        const targetTiltX = isReduced ? 0 : Math.max(-1, Math.min(1, state.pointerX)) * 0.17 * state.targetHover;
        const targetTiltY = isReduced ? 0 : -Math.max(-1, Math.min(1, state.pointerY)) * 0.14 * state.targetHover;
        const blend = isReduced ? 1 : 1 - Math.exp(-10 * Math.min(dt, 0.05));

        state.tiltX += (targetTiltX - state.tiltX) * blend;
        state.tiltY += (targetTiltY - state.tiltY) * blend;
        state.hover += (state.targetHover - state.hover) * blend;

        if (state.targetHover > 0) {
            state.lightX += (state.pointerX - state.lightX) * blend;
            state.lightY += (state.pointerY - state.lightY) * blend;
        }

        const rotY = (state.tiltX * 52).toFixed(3);
        const rotX = (state.tiltY * 52).toFixed(3);
        const lift = (state.hover * 10).toFixed(2);
        const pxPercent = (((state.lightX + 1) * 0.5) * 100).toFixed(2);
        const pyPercent = (((state.lightY + 1) * 0.5) * 100).toFixed(2);

        stage.style.setProperty('--holo-rx', `${rotX}deg`);
        stage.style.setProperty('--holo-ry', `${rotY}deg`);
        stage.style.setProperty('--holo-tz', `${lift}px`);
        stage.style.setProperty('--holo-px', `${pxPercent}%`);
        stage.style.setProperty('--holo-py', `${pyPercent}%`);
        stage.style.setProperty('--holo-hover', state.hover.toFixed(4));
    };
}

function startFallbackLoop(cards) {
    document.body.dataset.holoEngine = 'css-3d';
    let lastTime = performance.now();

    const tick = (now) => {
        const dt = Math.min((now - lastTime) / 1000, 0.05);
        lastTime = now;

        for (const item of cards) {
            if (item.inView && !item.card.classList.contains('hidden')) {
                item.step(dt);
            }
        }
        requestAnimationFrame(tick);
    };

    requestAnimationFrame(tick);
}

async function initHolographicCards() {
    const projectCards = Array.from(document.querySelectorAll('.project-card'));
    const skillCards = Array.from(document.querySelectorAll('.skill-card'));
    const allTargets = [
        ...projectCards.map(card => ({ card, variant: 0 })),
        ...skillCards.map(card => ({ card, variant: 1 })),
    ];

    if (!allTargets.length) {
        return;
    }

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const cards = allTargets.map(({ card, variant }) => {
        const stage = wrapCardStage(card, variant);
        const canvas = stage.querySelector('.holo-canvas');
        const state = {
            pointerX: 0.25,
            pointerY: -0.25,
            targetHover: 0,
            tiltX: 0,
            tiltY: 0,
            hover: 0,
            lightX: 0.25,
            lightY: -0.25,
        };

        const step = setupCardInteraction(card, stage, state, reducedMotion);

        return {
            card,
            stage,
            canvas,
            variant,
            state,
            step,
            inView: false,
            surface: null,
        };
    });

    const visibilityObserver = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            const match = cards.find(c => c.card === entry.target);
            if (match) {
                match.inView = entry.isIntersecting;
            }
        });
    }, { rootMargin: '120px 0px' });

    cards.forEach(item => visibilityObserver.observe(item.card));

    if (!('gpu' in navigator)) {
        startFallbackLoop(cards);
        return;
    }

    try {
        const [{ clock, effect, frameLoop, init, surface }, { prepareShader }] = await Promise.all([
            import(VGPU_URL),
            import(WGSL_PREPARE_URL),
        ]);

        const gpu = await init();
        const preferredFormat = navigator.gpu.getPreferredCanvasFormat();
        const compiledSource = prepareShader(HOLOGRAPHIC_WGSL, 'holographic-card.wgsl');
        const shader = effect(gpu, compiledSource, {
            label: 'portfolio-holographic-card',
            set: {
                params: {
                    resolution: [320, 320],
                    tilt: [0, 0],
                    pointer: [0.25, -0.25],
                    hover: 0,
                    time: 0,
                    theme: 0,
                    dpr: 1,
                    variant: 0,
                },
            },
        });

        await shader.compile({ colors: [preferredFormat] });

        const ensureSurface = (item) => {
            if (item.surface || item.card.classList.contains('hidden')) {
                return item.surface;
            }
            if (item.canvas.clientWidth === 0 || item.canvas.clientHeight === 0) {
                return null;
            }
            item.surface = surface(gpu, item.canvas, {
                dpr: [1, 2],
                alphaMode: 'premultiplied',
                clearColor: [0, 0, 0, 0],
                label: `holo-surface-${item.variant}`,
            });
            return item.surface;
        };

        document.body.dataset.holoEngine = 'vgpu-webgpu';
        document.body.classList.add('holo-webgpu-active');

        const timer = clock(gpu);
        frameLoop(gpu, (currentFrame) => {
            const dt = Math.min(timer.deltaTime, 0.05);
            const isLight = document.documentElement.getAttribute('data-theme') === 'light' ? 1 : 0;

            for (const item of cards) {
                if (!item.inView || item.card.classList.contains('hidden')) {
                    continue;
                }

                item.step(dt);
                const cardSurface = ensureSurface(item);
                if (!cardSurface || cardSurface.size[0] <= 0 || cardSurface.size[1] <= 0) {
                    continue;
                }

                shader.set({
                    params: {
                        resolution: cardSurface.size,
                        tilt: [item.state.tiltX, item.state.tiltY],
                        pointer: [item.state.lightX, item.state.lightY],
                        hover: item.state.hover,
                        time: timer.time,
                        theme: isLight,
                        dpr: cardSurface.dpr || 1,
                        variant: item.variant,
                    },
                });
                currentFrame.pass(cardSurface, shader);
            }
        }, { fps: 60 });
    } catch (error) {
        console.warn('vgpu WebGPU indisponível neste navegador, usando fallback 3D CSS:', error);
        startFallbackLoop(cards);
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
        void initHolographicCards();
    });
} else {
    void initHolographicCards();
}
