/* Lazunox Piezas — Copyright (c) 2026 bentec. MIT; see lazunox-piezas.LICENSE.txt. */
(function (global) {
  'use strict';
  const ns = 'http://www.w3.org/2000/svg';
  const element = (value) => {
    const node = typeof value === 'string' ? document.querySelector(value) : value;
    if (!node || !node.style) throw Error('Piezas: falta el elemento ' + value);
    return node;
  };
  const time = (o, fallback = 2) => {
    const inicio = o.inicio ?? 0, duracion = o.duracion ?? fallback;
    if (!Number.isFinite(inicio) || inicio < 0 || !Number.isFinite(duracion) || duracion <= 0) throw Error('Piezas: tiempo inválido');
    return [inicio, duracion];
  };
  // No callbacks: el render busca con eventos suprimidos. Los modificadores se evalúan al pintar.
  const tween = (tl, node, from, to, at, duration, ease = 'power2.inOut') => {
    tl.fromTo(node, { force3D: false, ...from }, { ...to, duration, ease, force3D: false, immediateRender: true, lazy: false }, at);
  };
  const child = (parent, name, tag, css, text) => {
    let node = parent.querySelector('[data-pieza="' + name + '"]');
    if (!node) {
      node = document.createElement(tag);
      node.dataset.pieza = name;
      node.style.cssText = css;
      if (text !== undefined) node.textContent = text;
      parent.append(node);
    }
    return node;
  };
  const svg = (parent, name, content) => {
    let node = parent.querySelector('[data-pieza="' + name + '"]');
    if (!node) {
      node = document.createElementNS(ns, 'svg');
      node.dataset.pieza = name;
      node.setAttribute('viewBox', '0 0 600 600');
      node.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none';
      node.innerHTML = content;
      parent.append(node);
    }
    return node;
  };
  const box = (value) => {
    const node = element(value);
    if (getComputedStyle(node).position === 'static') node.style.position = 'relative';
    return node;
  };
  const size = (node) => ({ w: node.clientWidth || 1080, h: node.clientHeight || 1920 });
  const mountScene = (value, o) => {
    const node = box(value), { w, h } = size(node), vertical = h > w * 1.3;
    node.style.overflow = 'hidden';
    node.style.backgroundColor = o.fondo ?? '#183e35';
    node.style.color = o.tinta ?? '#fff5df';
    node.style.fontFamily = o.fuente ?? 'Arial, sans-serif';
    const safe = child(node, 'zona', 'div', `position:absolute;left:${vertical ? 8.4 : 6}%;right:${vertical ? 8.4 : 6}%;top:${vertical ? 12 : 9}%;height:${vertical ? 55 : 82}%;z-index:3;display:flex;flex-direction:column;justify-content:space-between;gap:${h * .016}px`);
    return { node, w, h, vertical, safe };
  };
  const label = (parent, name, text, font, css = '') => child(parent, name, 'div', `margin:0;font-size:${font}px;line-height:1.16;overflow-wrap:break-word;${css}`, text);

  function dorar(tl, target, o = {}) {
    const node = box(target), [at, d] = time(o, 4);
    const surface = node.querySelector('[data-superficie]') || node;
    tween(tl, surface, { filter: 'sepia(0) saturate(0.2) brightness(1.55) contrast(0.75)', scale: .96 }, { filter: 'sepia(0.85) saturate(2.1) brightness(0.72) contrast(1.18)', scale: 1.04 }, at, d);
    const light = child(node, 'calor', 'div', 'position:absolute;inset:-8%;border-radius:inherit;pointer-events:none;background:radial-gradient(ellipse at 50% 80%,#ff9c2244,transparent 65%);mix-blend-mode:screen;opacity:0');
    tween(tl, light, { opacity: 0, scale: .8 }, { opacity: .9, scale: 1.15 }, at, d);
    const shine = child(node, 'brillo', 'div', 'position:absolute;inset:0;border-radius:inherit;overflow:hidden;pointer-events:none;background:linear-gradient(110deg,transparent 25%,#fff3b455 46%,transparent 62%);opacity:0');
    tween(tl, shine, { xPercent: -75, opacity: 0 }, { xPercent: 55, opacity: .6 }, at + d * .25, d * .75);
    return node;
  }
  function vapor(tl, target, o = {}) {
    const node = box(target), [at, d] = time(o, 4);
    const steam = svg(node, 'vapor', Array.from({ length: 3 }, (_, i) => `<path d="M${210 + i * 90} 330 C${150 + i * 90} 270 ${280 + i * 90} 225 ${210 + i * 90} 160 S${260 + i * 90} 70 ${220 + i * 90} 20" fill="none" stroke="${o.color ?? '#fff4df'}" stroke-width="9" stroke-linecap="round"/>`).join(''));
    steam.style.top = '-30%'; steam.style.height = '100%';
    [...steam.children].forEach((p, i) => {
      const start = at + i * d * .06, cycle = (d - i * d * .06) / 2;
      tween(tl, p, { y: 90, scaleX: .75, transformOrigin: '50% 100%' }, { y: -55, scaleX: 1.1, repeat: 1 }, start, cycle, 'none');
      tween(tl, p, { opacity: 0 }, { opacity: .65 }, start, cycle * .25, 'sine.out');
      tl.to(p, { opacity: 0, duration: cycle * .3, ease: 'sine.in' }, start + cycle * .7);
      tl.to(p, { opacity: .65, duration: cycle * .25, ease: 'sine.out' }, start + cycle);
      tl.to(p, { opacity: 0, duration: cycle * .3, ease: 'sine.in' }, start + cycle * 1.7);
    });
    return node;
  }
  function servir(tl, target, o = {}) {
    const node = element(target), [at, d] = time(o, 2);
    tween(tl, node, { x: -(o.recorrido ?? 180), y: -(o.altura ?? 600), rotation: o.giro ?? -16, scale: .75 }, { x: 0, y: 0, rotation: 0, scale: 1 }, at, d, 'bounce.out');
    if (o.sombra) tween(tl, element(o.sombra), { scaleX: .35, opacity: .08 }, { scaleX: 1, opacity: .3 }, at, d, 'power3.out');
    return node;
  }
  function armar(tl, target, o = {}) {
    const node = element(target), [at, d] = time(o);
    const parts = [...node.querySelectorAll('[data-parte]')];
    if (!parts.length) throw Error('Piezas.armar: añade hijos data-parte');
    parts.forEach((p, i) => tween(tl, p, { x: (i % 2 ? 1 : -1) * (o.distancia ?? 300), y: (i % 3 - 1) * 100, rotation: (i % 2 ? 1 : -1) * 18, opacity: 0 }, { x: 0, y: 0, rotation: 0, opacity: 1 }, at + i * d * .12 / parts.length, d * .85, 'back.out(1.25)'));
    return node;
  }
  function llenar(tl, target, o = {}) {
    const node = box(target), [at, d] = time(o, 3);
    const liquid = node.querySelector('[data-liquido]') || child(node, 'liquido', 'div', `position:absolute;inset:8%;background:${o.color ?? '#a25a2a'};border-radius:inherit`);
    tween(tl, liquid, { clipPath: 'inset(100% 0% 0% 0%)' }, { clipPath: `inset(${100 - (o.nivel ?? 88)}% 0% 0% 0%)` }, at, d, 'power1.inOut');
    const stream = child(node, 'chorro', 'div', `position:absolute;left:48%;top:-55%;width:4%;height:140%;background:${o.color ?? '#a25a2a'};border-radius:40%;transform-origin:50% 0%;opacity:0`);
    tween(tl, stream, { scaleY: 0, opacity: 0 }, { scaleY: 1, opacity: .8 }, at, d * .12, 'power3.in');
    tl.to(stream, { scaleY: 0, opacity: 0, duration: d * .12, ease: 'power2.out' }, at + d * .88);
    return node;
  }
  function sellar(tl, target, o = {}) {
    const node = box(target), [at, d] = time(o);
    const folds = [...node.querySelectorAll('[data-pliegue]')];
    if (folds.length) folds.forEach((p, i) => tween(tl, p, { scaleY: .08, rotation: -35, opacity: .2, transformOrigin: '50% 100%' }, { scaleY: 1, rotation: 0, opacity: 1 }, at + i * d * .65 / folds.length, d * .35, 'back.out(1.3)'));
    else {
      const fold = node.querySelector('[data-solapa]') || child(node, 'solapa', 'div', `position:absolute;left:0;right:0;top:0;height:22%;background:${o.color ?? '#b5834e'};border-bottom:3px solid #29170e44;transform-origin:50% 0%`);
      tween(tl, fold, { scaleY: .05, skewX: -12 }, { scaleY: 1, skewX: 0 }, at, d * .7, 'power3.out');
      const seal = child(node, 'sello', 'div', `position:absolute;left:43%;top:10%;width:14%;aspect-ratio:1;border-radius:50%;background:${o.sello ?? '#183e35'};box-shadow:0 6px 10px #0002;opacity:0`);
      tween(tl, seal, { scale: 1.7, opacity: 0, rotation: -18 }, { scale: 1, opacity: 1, rotation: 0 }, at + d * .65, d * .35, 'back.out(1.2)');
    }
    return node;
  }
  function cartelAbierto(tl, target, o = {}) {
    const node = box(target), [at, d] = time(o, 1.2);
    const face = child(node, 'cartel', 'div', `position:absolute;inset:0;border:5px solid currentColor;border-radius:18px;display:grid;place-items:center;background:${o.fondo ?? '#eab361'};color:${o.tinta ?? '#183e35'};font:bold ${size(node).w * .13}px Arial;box-shadow:0 18px 36px #0003;transform-origin:50% 0%`);
    const front = child(face, 'cerrado', 'span', 'grid-area:1/1', o.antes ?? 'CERRADO');
    const back = child(face, 'abierto', 'span', 'grid-area:1/1;opacity:0;visibility:hidden', o.despues ?? 'ABIERTO');
    tween(tl, face, { scaleY: 1 }, { scaleY: .025 }, at, d * .45, 'power3.in');
    tl.to(face, { scaleY: 1, duration: d * .55, ease: 'back.out(1.15)' }, at + d * .45);
    // autoAlpha deja la cara oculta con visibility:hidden: la revisión no la cuenta como texto que tapa a la otra.
    tween(tl, front, { autoAlpha: 1 }, { autoAlpha: 0 }, at + d * .44, d * .02, 'none');
    tween(tl, back, { autoAlpha: 0 }, { autoAlpha: 1 }, at + d * .44, d * .02, 'none');
    return node;
  }
  const number = (tl, node, from, to, at, d, format) => {
    tween(tl, node, { textContent: from }, { textContent: to, modifiers: { textContent: (v) => format(Number(v)) } }, at, d, 'none');
    node.textContent = format(from);
  };
  function reloj(tl, target, o = {}) {
    const node = box(target), [at, d] = time(o, 3), from = o.desde ?? 8, to = o.hasta ?? 20;
    const dial = svg(node, 'reloj', `<circle cx="300" cy="300" r="264" fill="${o.fondo ?? '#fff2da'}" stroke="${o.color ?? '#183e35'}" stroke-width="16"/>${Array.from({ length: 12 }, (_, i) => `<path d="M300 56v26" stroke="${o.color ?? '#183e35'}" stroke-width="8" stroke-linecap="round" transform="rotate(${i * 30} 300 300)"/>`).join('')}<g data-hora><path d="M300 300V164" stroke="${o.color ?? '#183e35'}" stroke-width="22" stroke-linecap="round"/></g><g data-minuto><path d="M300 300V100" stroke="${o.acento ?? '#bd763d'}" stroke-width="10" stroke-linecap="round"/></g><circle cx="300" cy="300" r="18" fill="${o.color ?? '#183e35'}"/>`);
    tween(tl, dial.querySelector('[data-hora]'), { rotation: from * 30, svgOrigin: '300 300' }, { rotation: to * 30 }, at, d, 'none');
    tween(tl, dial.querySelector('[data-minuto]'), { rotation: from * 360, svgOrigin: '300 300' }, { rotation: to * 360 }, at, d, 'none');
    const readout = child(node, 'hora', 'div', `position:absolute;left:0;right:0;top:105%;text-align:center;font:bold ${size(node).w * .15}px Arial;font-variant-numeric:tabular-nums`);
    number(tl, readout, from * 60, to * 60, at, d, (v) => `${Math.floor(v / 60) % 24}:${String(Math.floor(v) % 60).padStart(2, '0')}`);
    return node;
  }
  function pinMapa(tl, target, o = {}) {
    const node = box(target), [at, d] = time(o, 2);
    const map = svg(node, 'mapa', `<rect width="600" height="600" fill="${o.fondo ?? '#e5d4b5'}"/>${[90, 290, 510].map((v) => `<path d="M${v} 0V600M0 ${v}H600" stroke="#fff9eb" stroke-width="28"/>`).join('')}<path d="M0 430Q260 330 600 460" fill="none" stroke="#99bcb8" stroke-width="36"/><ellipse data-onda cx="300" cy="360" rx="76" ry="24" fill="none" stroke="${o.color ?? '#183e35'}" stroke-width="5"/><g data-pin><path d="M300 360C276 324 236 286 236 250a64 64 0 1 1 128 0c0 36-40 74-64 110" fill="${o.color ?? '#183e35'}"/><circle cx="300" cy="250" r="23" fill="#fff9eb"/></g>`);
    tween(tl, map.querySelector('[data-pin]'), { y: -450, scale: 1.15, svgOrigin: '300 360' }, { y: 0, scale: 1 }, at, d * .7, 'bounce.out');
    tween(tl, map.querySelector('[data-onda]'), { scale: .1, opacity: .8, svgOrigin: '300 360' }, { scale: 2.3, opacity: 0 }, at + d * .5, d * .5, 'power2.out');
    return node;
  }
  function contador(tl, target, o = {}) {
    const node = element(target), [at, d] = time(o), decimals = o.decimales ?? 0;
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 4) throw Error('Piezas: decimales entre 0 y 4');
    const format = (n) => (o.prefijo ?? '') + n.toFixed(decimals).replace('.', ',') + (o.sufijo ?? '');
    number(tl, node, o.desde ?? 0, o.hasta ?? 100, at, d, format);
    node.style.fontVariantNumeric = 'tabular-nums';
    return node;
  }
  function transformarEn(tl, target, o = {}) {
    const node = element(target), [at, d] = time(o, .65), root = node.closest('[data-composition-id]') || node.parentElement;
    const r = node.getBoundingClientRect(), c = root.getBoundingClientRect();
    const scale = Math.hypot(c.width, c.height) * 2 / Math.max(1, Math.min(r.width, r.height));
    if (getComputedStyle(node).transform === 'none') node.style.transform = 'translate(0px, 0px)';
    // .to preserva el estado logrado por dorar/servir; nunca reescribe el cuadro cero.
    tl.to(node, { x: c.left + c.width / 2 - (r.left + r.width / 2), y: c.top + c.height / 2 - (r.top + r.height / 2), scale, borderRadius: 0, ...(o.color ? { backgroundColor: o.color } : {}), duration: d, ease: 'power3.in', force3D: false, lazy: false }, at);
    if (o.siguiente) {
      const next = element(o.siguiente);
      // El objeto cubre el lienzo antes del relevo: nunca se funden dos titulares.
      next.style.opacity = '0';
      tl.to(next, { opacity: 1, duration: 0, lazy: false }, at + d);
    }
    return node;
  }
  function escenaFoto(tl, target, o = {}) {
    const { node, w, h, vertical, safe } = mountScene(target, o), [at, d] = time(o, 5);
    const visual = node.querySelector('[data-foto]');
    if (!visual) throw Error('Piezas.escenaFoto: añade una foto o figura data-foto');
    for (const prop of node.children) if (prop !== visual && prop !== safe) prop.style.zIndex = '2';
    const frame = child(node, 'encuadre', 'div', 'position:absolute;inset:0;overflow:hidden;z-index:0');
    frame.append(visual);
    visual.style.cssText += ';position:absolute;inset:0;width:100%;height:100%;object-fit:cover';
    child(node, 'degradado', 'div', 'position:absolute;inset:0;z-index:1;background:linear-gradient(180deg,#0002 0%,transparent 28%,#0007 54%,#000d 100%);pointer-events:none');
    const eyebrow = label(safe, 'rotulo', o.rotulo ?? '', w * (vertical ? .041 : .025), 'font-weight:700;letter-spacing:.12em;text-transform:uppercase');
    const title = label(safe, 'titular', o.titulo ?? '', Math.min(w * .115, h * .09), `font-weight:900;max-width:${vertical ? 95 : h > w * .9 ? 90 : 58}%;text-wrap:balance`);
    tween(tl, visual, { scale: 1.02, xPercent: -1 }, { scale: 1.12, xPercent: 1 }, at, d, 'none');
    // El titular ya se lee en la miniatura; solo se descubre el último 10 %.
    tween(tl, title, { clipPath: 'inset(0% 10% 0% 0%)' }, { clipPath: 'inset(0% 0% 0% 0%)' }, at, Math.min(.65, d), 'expo.out');
    eyebrow.style.textShadow = title.style.textShadow = '0 3px 24px #0005';
    return node;
  }
  function escenaCierre(tl, target, o = {}) {
    const { node, w, h, vertical, safe } = mountScene(target, o), [at, d] = time(o, 4);
    for (const prop of node.children) if (prop !== safe) prop.style.zIndex = '2';
    const decor = svg(node, 'cierre-fondo', '<circle cx="300" cy="300" r="270" fill="none" stroke="currentColor" stroke-width="14"/><circle cx="300" cy="300" r="200" fill="currentColor" fill-opacity=".12" stroke="currentColor" stroke-width="7"/><path d="M0 300H600M300 0V600" stroke="currentColor" stroke-width="9"/>');
    decor.style.cssText += ';top:40%;left:8%;width:120%;height:90%;opacity:.38;z-index:0';
    const brand = label(safe, 'marca', o.marca ?? '', Math.min(w * .13, h * .11), 'font-weight:900;text-wrap:balance');
    label(safe, 'dato', o.dato ?? '', w * (vertical ? .05 : .03), 'max-width:90%;white-space:pre-line');
    const cta = label(safe, 'llamada', o.llamada ?? '', w * (vertical ? .052 : .032), `align-self:flex-start;border-bottom:4px solid currentColor;padding-bottom:${h * .015}px;font-weight:700`);
    tween(tl, brand, { y: 30, clipPath: 'inset(0% 0% 20% 0%)' }, { y: 0, clipPath: 'inset(0% 0% 0% 0%)' }, at, .6, 'power4.out');
    tween(tl, cta, { x: -24, opacity: .25 }, { x: 0, opacity: 1 }, at + .25, .5, 'expo.out');
    tween(tl, decor, { rotation: -15 }, { rotation: 15 }, at, d, 'none');
    return node;
  }
  global.LazunoxPiezas = Object.freeze({ dorar, vapor, servir, armar, llenar, sellar, cartelAbierto, reloj, pinMapa, contador, transformarEn, escenaFoto, escenaCierre });
})(window);
