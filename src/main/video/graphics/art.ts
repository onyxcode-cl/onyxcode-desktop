// Solo fuente estática. Colores, tiempo y tamaño se suministran como datos en el navegador.
export const artSource = String.raw`
function drawArt(c, kind, w, h, t, colors) {
  const [paper, ink, primary, secondary] = colors
  const { PI, sin, cos, min, max, exp } = Math
  const turn = PI * 2
  const size = min(w, h)
  const alpha = c.globalAlpha
  const hash = (i) => (Math.imul(i + 81, 1597334677) >>> 0) / 4294967296
  const bell = (x) => exp(-x * x)
  function tint(a, b, u) {
    const A = parseInt(a.slice(1), 16),
      B = parseInt(b.slice(1), 16)
    const channel = (n) => Math.round(((A >> n) & 255) * (1 - u) + ((B >> n) & 255) * u)
    return 'rgb(' + [channel(16), channel(8), channel(0)].join(',') + ')'
  }
  function fill(color, opacity = 1) {
    c.fillStyle = color
    c.globalAlpha = alpha * opacity
    c.fill()
  }
  function line(color, weight, opacity = 1) {
    c.strokeStyle = color
    c.globalAlpha = alpha * opacity
    c.lineWidth = weight
    c.stroke()
  }
  function circle(x, y, r) {
    c.beginPath()
    c.arc(x, y, r, 0, turn)
  }
  function halo(x, y, r, color, opacity) {
    const g = c.createRadialGradient(x, y, 0, x, y, r)
    g.addColorStop(0, color)
    g.addColorStop(0.5, color + '47')
    g.addColorStop(1, color + '00')
    circle(x, y, r)
    fill(g, opacity)
  }

  if (!(size > 0) || !(alpha > 0)) return
  c.save()
  c.lineJoin = 'round'
  c.lineCap = 'round'
  try {
    // Un pulso gráfico sin relación con las muestras de la pista de audio.
    if (kind === 'espectro') {
      c.scale(w / 1000, h / 1000)
      const ripple = (u) => 0.37 * sin(9 * u - 4.2 * t) + 0.25 * sin(17 * u - 6.5 * t)
      const envelope = (u) =>
        (1 - u * u) *
        (55 +
          290 * bell((u + 0.39 + 0.16 * cos(2.5 * t)) * 5.2) +
          304 * bell((u - 0.1 + 0.15 * sin(3 * t)) * 4.8) +
          208 * bell((u - 0.54 + 0.07 * cos(t)) * 8))
      const amplitude = (u) => 394 * Math.tanh(envelope(u) / 343)
      halo(-188 + 100 * cos(2 * t), -25, 209, primary, 0.16)
      halo(180 - 75 * sin(3 * t), 0, 239, secondary, 0.21)
      for (let j = 0; j < 7; j++) {
        c.beginPath()
        for (let k = 0; k <= 162; k++) {
          const u = k / 81 - 1
          const y = amplitude(u) * (0.36 * sin(7 * u - 4 * t + 0.37 * j) + ripple(u))
          c.lineTo(487 * u, y)
        }
        line(j % 2 ? primary : secondary, 1.6, 0.24)
      }
      const ramp = c.createLinearGradient(-470, 0, 470, 0)
      ramp.addColorStop(0, secondary)
      ramp.addColorStop(0.36 + 0.09 * sin(2 * t), primary)
      ramp.addColorStop(0.55 + 0.09 * sin(2 * t), tint(primary, ink, 0.57))
      ramp.addColorStop(1, secondary)
      for (let i = -25; i <= 25; i++) {
        const u = i / 25,
          x = 19 * i
        const a = amplitude(u)
        const v = 5 + a * (0.67 + 0.19 * cos(74 * u - 7 * t) + 0.13 * sin(37 * u + 11 * t))
        const y = ripple(u) * a * 0.19
        c.beginPath()
        c.moveTo(x, y - v)
        c.lineTo(x, y + v)
        line(ramp, 12)
        if (v > 37) {
          const opacity = min(1, (v - 37) / 65)
          for (const side of [-1, 1]) {
            const d = 16 + 22 * hash(i * i + side) + 8 * sin(i + t * 3)
            circle(x, y + side * (v + d), 3)
            fill(ramp, 0.76 * opacity)
          }
        }
      }
      return
    }
    if (kind === 'modulos') {
      c.scale(size / 1000, size / 1000)
      c.lineCap = 'butt'
      // Aspa que se pliega sobre el eje del disco.
      c.save()
      c.translate(-235, -235)
      c.rotate(t * 0.44)
      for (let i = 0; i < 16; i++) {
        c.rotate(turn / 16)
        const r = 192 + 24 * sin(3 * t + (i * PI) / 4)
        c.beginPath()
        c.moveTo(0, 0)
        c.lineTo(r, 0)
        line(primary, 35 + 6 * cos(t * 2.5))
      }
      circle(0, 0, 48 + 9 * sin(t * 3))
      fill(paper)
      c.restore()

      // Arcos concéntricos que intercambian el primer y segundo plano.
      for (let i = 0; i < 5; i++) {
        const angle = 0.57 + 0.39 * sin(2 * t - i * 0.47)
        c.beginPath()
        c.arc(10, -10, 418 - i * 85, -PI / 2, 0)
        line(secondary, 77)
        c.beginPath()
        c.arc(10, -10, 418 - i * 85, -PI / 2, -angle)
        line(ink, 77)
      }

      // Persiana de semicírculos alternados.
      for (let i = 0; i < 3; i++) {
        const y = 13 + 150 * i
        const x = -235 + 73 * sin(2 * t - i * 0.78)
        for (const side of [-1, 1]) {
          c.beginPath()
          c.moveTo(x, y)
          c.lineTo(side < 0 ? -460 : -10, y)
          c.bezierCurveTo(side < 0 ? -460 : -10, y + 177, x, y + 177, x, y)
          fill((i % 2 === 0) === side < 0 ? secondary : ink)
        }
      }

      // Anillos excéntricos con centro flotante.
      const a = 1.25 * t
      c.save()
      c.translate(235, 235)
      c.rotate(0.2 * sin(t))
      circle(0, 0, 220)
      fill(primary)
      for (let i = 0; i < 10; i++) {
        const p = i / 10
        c.beginPath()
        c.arc(51 * p * cos(a), 51 * p * sin(a), 192 - 15 * i, 0, turn)
        line(paper, 7)
      }
      circle(54 * cos(a), 54 * sin(a), 35)
      fill(secondary)
      c.restore()
      return
    }
    if (kind === 'recortes') {
      c.scale(size / 1000, size / 1000)
      const sunX = 88 + 46 * sin(t * 0.48),
        sunY = -186 + 42 * cos(t * 0.87)
      const mist = tint(paper, secondary, 0.42)
      // Recorte de papel con borde curvo. La forma de cada cordillera avanza a una velocidad distinta.
      c.save()
      c.beginPath()
      c.moveTo(-399, 57)
      c.bezierCurveTo(-399, -239, -238, -450, 63, -450)
      c.bezierCurveTo(342, -450, 423, -214, 423, 99)
      c.bezierCurveTo(423, 310, 250, 431, -42, 431)
      c.bezierCurveTo(-332, 431, -399, 332, -399, 57)
      c.clip()
      const sky = c.createLinearGradient(0, -450, 0, 32)
      sky.addColorStop(0, secondary)
      sky.addColorStop(0.69, mist)
      sky.addColorStop(1, paper)
      fill(sky)
      for (let i = 1; i < 5; i++) {
        circle(sunX, sunY, 148 + 18 * i + 7 * sin(t * 1.8 - i * 0.6))
        line(paper, 2, 0.68)
      }
      circle(sunX, sunY, 144)
      fill(primary)
      // Tiras de nube, siluetas en vuelo.
      for (let i = 0; i < 5; i++) {
        const x = (i % 2 ? 287 : -284) + 52 * sin(0.7 * t + i)
        const y = -318 + i * 49
        c.beginPath()
        c.moveTo(x - 98, y)
        c.bezierCurveTo(x + 16, y - 5, x + 85, y - 20, x + 217, y)
        fill(paper, 0.76)
      }
      for (let i = 0; i < 3; i++) {
        const x = -150 + 49 * i + 56 * sin(t * 0.53)
        const y = -203 - 40 * i + 14 * cos(t * 1.25 + i)
        const s = 0.8 + 0.22 * sin(i * 4)
        const wing = 9 + 9 * sin(t * 4.9 + i)
        c.beginPath()
        c.moveTo(x - 19 * s, y - wing * s)
        c.quadraticCurveTo(x - 6 * s, y - 9 * s, x, y)
        c.quadraticCurveTo(x + 7 * s, y - 7 * s, x + 19 * s, y - wing * s)
        line(ink, 4 * s)
      }

      const ridges = [tint(primary, secondary, 0.5), tint(primary, ink, 0.18), tint(primary, ink, 0.48), tint(primary, ink, 0.76)]
      function hill(i, x) {
        const q = x + 75 * sin(t * (0.17 + i * 0.14) + i * 2.6)
        return 17 + i * 76 + 67 * cos(0.008 * q + i * 2) + 26 * sin(0.017 * q - i * 3.1) + 10 * sin(0.029 * q + i * 1.2)
      }
      for (let i = 0; i < ridges.length; i++) {
        for (const dy of [0, 14, 22]) {
          c.beginPath()
          for (let x = -445; x <= 445; x += 4) c.lineTo(x, dy + hill(i, x))
          if (dy === 0) {
            c.lineTo(450, 492)
            c.lineTo(-445, 492)
            fill(ridges[i])
            line(paper, 3, 0.37)
          } else line(paper, 1.3, 0.32)
        }
      }
      c.beginPath()
      c.moveTo(-450, 366)
      c.bezierCurveTo(-228, 382, -241, 294, -72, 361 + 13 * sin(t))
      c.bezierCurveTo(89, 422, 225, 261, 442, 321)
      c.lineTo(450, 473)
      c.lineTo(-450, 473)
      fill(ink)
      // Grano fijo, sin parpadeo al saltar de instante.
      for (let i = 0; i < 930; i++) {
        const x = hash(i * i + 704) * 896 - 448
        const y = hash(i * i * 3 + i) * 900 - 450
        c.fillStyle = i % 2 ? ink : paper
        c.globalAlpha = alpha * 0.116
        c.fillRect(x, y, 1.8, 1.8)
      }
      c.restore()

      // Dos ramas articuladas se mueven en primer plano, fuera de la máscara.
      for (const side of [-1, 1]) {
        c.save()
        c.translate(92 * side, 407)
        c.scale(side, 1)
        const length = side > 0 ? 378 : 554
        const sway = 16 * cos(t * 1.6 + side)
        const px = (u) => 29 * u + u * u * (299 + sway)
        const py = (u) => -u * length + u * u * 121
        c.beginPath()
        for (let i = 0; i <= 27; i++) c.lineTo(px(i / 29), py(i / 29))
        line(ink, 5)
        for (let i = 0; i < 10; i++) {
          const u = 0.11 + i * 0.09
          const s = i % 2 === 0 ? -1 : 1
          const angle = -0.81 + u * 0.6 + s * 0.78 + 0.08 * sin(t * 2.3 - i * 0.7)
          const r = 142 - 52 * u + 16 * sin(i * 7)
          c.save()
          c.translate(px(u), py(u))
          c.rotate(angle)
          c.beginPath()
          c.moveTo(0, 0)
          c.bezierCurveTo(25, -29, r * 0.7, -41, r, -9)
          c.bezierCurveTo(r * 0.76, 7, 35, 42, 0, 0)
          fill(ink)
          c.beginPath()
          c.moveTo(0, 0)
          c.quadraticCurveTo(r * 0.55, -4, r, -9)
          c.bezierCurveTo(r * 0.76, 7, 35, 42, 0, 0)
          fill(tint(ink, primary, 0.33))
          c.restore()
        }
        c.restore()
      }
      return
    }
    if (kind === 'particulas') {
      c.scale(size / 1000, size / 1000)
      c.rotate(-0.47 + 0.25 * sin(t * 0.45))
      // Un disco de partículas en perspectiva, con estelas en la cara cercana.
      const tilt = 0.63 + 0.23 * sin(t * 0.72)
      halo(-120, 0, 351, primary, 0.17)
      halo(130, 0, 321, secondary, 0.17)
      for (let i = 0; i < 760; i++) {
        const j = i * i
        const u = hash(j + 29),
          v = hash(j * 3 + i + 13),
          d = hash(j * 7 + i * 23 + 5)
        const theta = (i * turn) / 5 + u * 4 + t * (1.35 - 0.89 * u) + v * (2.75 - 1.96 * u)
        const r = 71 + 340 * u + 16 * sin(theta * 3 + 2 * t)
        const z = sin(theta) * r
        const x = r * cos(theta)
        const y = tilt * z + (d - 0.5) * (122 + 80 * cos(2 * theta - t))
        const power = (0.69 + 0.3 * sin(i * 17 + t * 2.3)) * (0.86 + (0.14 * z) / 426)
        const radius = 0.78 + 2.56 * v * v + max(0, z) * 0.005
        const color = i % 3 ? primary : secondary
        if (i % 9 === 0) {
          halo(x, y, 5 * radius, color, 0.73 * power)
          if (i % 45 === 0) {
            const rays = radius * power * 5
            c.beginPath()
            c.moveTo(x - rays, y)
            c.lineTo(x + rays, y)
            c.moveTo(x, y - rays)
            c.lineTo(x, y + rays)
            line(ink, 1.6, power)
          }
        }
        if (i % 4 === 0) {
          const length = 0.071 * power
          c.beginPath()
          c.moveTo(x + length * z, y - length * tilt * x)
          c.lineTo(x, y)
          line(color, radius * 0.77, 0.62 * power)
        }
        circle(x, y, radius)
        fill(i % 5 ? color : ink, power)
      }
      return
    }
    if (kind === 'reticula') {
      c.scale(w / 1000, h / 1000)
      // La altura se calcula en el espacio de la malla, antes de proyectar.
      function project(u, v) {
        const depth = 0.76 + 0.19 * v
        const crest = bell((u - 0.44 * sin(t * 0.94 - v * 2)) * 2.29)
        const swell = 221 * crest * cos(v * 3 + u * 2 - 2.13 * t) + 85 * sin(5 * u - 1.46 * t + v)
        const x = (490 * u + 29 * sin(3 * v + t)) * depth
        const y = 220 * v + swell * depth - 28
        c.lineTo(x, y)
      }
      const meridians = c.createLinearGradient(0, -442, 0, 410)
      meridians.addColorStop(0, primary + '00')
      meridians.addColorStop(0.36, primary)
      meridians.addColorStop(0.67, secondary)
      meridians.addColorStop(1, secondary + '00')
      const parallels = c.createLinearGradient(-461, 0, 461, 0)
      parallels.addColorStop(0, secondary + '00')
      parallels.addColorStop(0.33, secondary)
      parallels.addColorStop(0.56 + 0.14 * sin(t * 1.26), ink)
      parallels.addColorStop(0.81, primary)
      parallels.addColorStop(1, primary + '00')
      for (let i = -20; i <= 20; i++) {
        const p = i / 20
        c.beginPath()
        for (let j = -50; j <= 50; j++) project(p, j / 50)
        line(meridians, 1.5, 0.52 * (1 - p * p))
        c.beginPath()
        for (let j = -50; j <= 50; j++) project(j / 50, p)
        const bright = bell((p - 0.8 * cos(t * 1.9)) * 6)
        line(parallels, 1.34 + 1.3 * bright, (0.47 + 0.49 * bright) * (1 - p * p))
      }
      return
    }
  } finally {
    c.restore()
  }
}
`
