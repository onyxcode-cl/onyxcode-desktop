/** Figuras originales, sin fotos, música ni recursos de red. Solo Piezas agrega animaciones. */
export const pieceNames = [
  'dorar',
  'vapor',
  'servir',
  'armar',
  'llenar',
  'sellar',
  'cartelAbierto',
  'reloj',
  'pinMapa',
  'contador',
  'transformarEn',
  'escenaFoto',
  'escenaCierre'
] as const
const bread = `<svg data-superficie viewBox="0 0 700 430" width="100%" height="100%"><defs><radialGradient id="masa"><stop stop-color="#ffe4a2"/><stop offset=".68" stop-color="#d99549"/><stop offset="1" stop-color="#9b5429"/></radialGradient><pattern id="poros" width="29" height="31" patternUnits="userSpaceOnUse"><circle cx="11" cy="13" r="2.3" fill="#713c21" opacity=".28"/></pattern></defs><ellipse cx="350" cy="381" rx="315" ry="26" fill="#160e0b" opacity=".3"/><path d="M38 332C28 170 105 62 350 55S674 184 662 332Q355 423 38 332" fill="url(#masa)"/><path d="M38 332C28 170 105 62 350 55S674 184 662 332Q355 423 38 332" fill="url(#poros)"/><g fill="none" stroke="#fff0c1" stroke-width="19" stroke-linecap="round"><path d="M198 210l70-63M318 227l80-72M448 237l77-69"/></g><path d="M80 337Q345 398 622 336" fill="none" stroke="#6e351d" stroke-width="9" opacity=".5"/></svg>`
const cup = `<svg viewBox="0 0 650 500" width="100%" height="100%"><ellipse cx="310" cy="442" rx="290" ry="35" fill="#081e18" opacity=".35"/><ellipse cx="310" cy="417" rx="274" ry="34" fill="#e5d4ba"/><path d="M490 198h55c113 0 84 164-40 163" fill="none" stroke="#f5e8cd" stroke-width="35"/><path d="M101 178h404l-29 163q-160 140-344 0z" fill="#fff0d7"/><ellipse cx="303" cy="181" rx="202" ry="58" fill="#e4c7a1"/><ellipse cx="303" cy="180" rx="178" ry="43" fill="#75401f"/><path d="M208 180q90-53 182 0q-92 44-182 0" fill="#ce9a66"/><path d="M254 174q42-30 96 0" fill="none" stroke="#f5dfb5" stroke-width="8"/></svg>`
const pastry = `<svg data-superficie viewBox="0 0 700 430" width="100%" height="100%"><ellipse cx="350" cy="372" rx="312" ry="25" fill="#210d09" opacity=".3"/><path d="M40 340Q85 75 350 87Q610 75 660 340Q350 410 40 340" fill="#d88e3e" stroke="#8d461f" stroke-width="8"/><path d="M91 317Q148 137 349 138Q542 137 609 317Q350 365 91 317" fill="#f6bf68"/><path d="M193 249Q325 120 479 233" fill="none" stroke="#ffdb96" stroke-width="23" stroke-linecap="round"/>${Array.from(
  { length: 14 },
  (_, i) => {
    const a = Math.PI + (i * Math.PI) / 13
    return `<ellipse data-pliegue cx="${350 + Math.cos(a) * 308}" cy="${340 + Math.sin(a) * 241}" rx="25" ry="16" fill="#f0b75d" stroke="#a85a28" stroke-width="4"/>`
  }
).join('')}</svg>`
const background = (color: string, kind = 'grain') =>
  `<svg data-foto viewBox="0 0 1080 1920" preserveAspectRatio="xMidYMid slice"><defs><radialGradient id="luz"><stop stop-color="#ffffff" stop-opacity=".12"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient><pattern id="grano" width="44" height="44" patternUnits="userSpaceOnUse"><circle cx="5" cy="8" r="1.4" fill="#fff" opacity=".08"/></pattern></defs><rect width="1080" height="1920" fill="${color}"/><ellipse cx="560" cy="740" rx="640" ry="800" fill="url(#luz)"/><path d="M0 1440Q540 1330 1080 1440V1920H0Z" fill="#000" opacity=".14"/><g stroke="#e8bc80" fill="none" opacity=".34" stroke-width="8"><path d="M-80 1920Q150 1570 460 1420M1120 1920Q890 1570 620 1470"/><path d="M65 1720l-36-115m76 64 8-130m55 73 20-116m621 169 18-130m48 191 35-130"/></g><g fill="#e8bc80" opacity=".28"><ellipse cx="70" cy="1630" rx="19" ry="44" transform="rotate(-28 70 1630)"/><ellipse cx="155" cy="1550" rx="19" ry="44" transform="rotate(25 155 1550)"/><ellipse cx="240" cy="1510" rx="19" ry="44" transform="rotate(40 240 1510)"/><ellipse cx="915" cy="1680" rx="19" ry="44" transform="rotate(28 915 1680)"/><ellipse cx="820" cy="1590" rx="19" ry="44" transform="rotate(-25 820 1590)"/></g>${kind === 'oven' ? '<path d="M70 1050V720a470 470 0 0 1 940 0v330" fill="#1d1510" stroke="#bd5f36" stroke-width="65"/><path d="M110 1030h860" stroke="#e4a65e" stroke-width="28"/><path d="M160 1110h760" stroke="#f8a14b" stroke-width="10"/>' : '<path d="M-80 1500Q580 1130 1200 1500v500H0" fill="#000" opacity=".12"/><circle cx="900" cy="350" r="270" fill="none" stroke="#fff" opacity=".07" stroke-width="50"/>'}</svg>`
const prop = (id: string, html: string, css = '') =>
  `<div id="${id}" style="position:absolute;left:17%;top:30%;width:66%;height:26%;${css}">${html}</div>`
const scene = (id: string, start: number, duration: number, body: string, z: number) => {
  // Cámara y objetos comparten un plano; las acciones actúan sobre hijos distintos.
  if (body.startsWith('<svg data-foto'))
    body = '<div data-foto>' + body.replace('<svg data-foto', '<svg style="position:absolute;inset:0;width:100%;height:100%"') + '</div>'
  return `<section id="${id}" class="clip" data-start="${start}" data-duration="${duration}" style="position:absolute;inset:0;z-index:${z}">${body}</section>`
}
function documentHtml(body: string, code: string, horizontal = false, duration = 15): string {
  const w = horizontal ? 1920 : 1080,
    h = horizontal ? 1080 : 1920
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><style>*{box-sizing:border-box}html,body{margin:0;width:${w}px;height:${h}px;overflow:hidden}#main{position:relative;width:${w}px;height:${h}px;overflow:hidden;background:#183e35;color:#fff4df;font-family:Arial,sans-serif}svg{display:block}p{margin:0}</style></head><body><div id="main" data-composition-id="main" data-start="0" data-width="${w}" data-height="${h}" data-duration="${duration}" data-fps="30">${body}</div><script src="assets/vendor/gsap.min.js"></script><script src="assets/vendor/lazunox-piezas.js"></script><script>const P=LazunoxPiezas,tl=gsap.timeline({paused:true});${code}\nwindow.__timelines={main:tl};</script></body></html>`
}
export function bakerySample(): string {
  return documentHtml(
    scene('horno', 0, 5.5, background('#853e2c', 'oven') + prop('pan', bread), 1) +
      scene('mesa', 5.1, 5.5, background('#ad6038') + prop('empanada', pastry), 2) +
      scene(
        'fin',
        10.2,
        4.8,
        prop(
          'bolsa',
          '<div style="position:absolute;inset:0;background:linear-gradient(90deg,#b98d58,#d3ad75 75%,#ad7b48);clip-path:polygon(0 0,5% 3%,10% 0,15% 3%,20% 0,25% 3%,30% 0,35% 3%,40% 0,45% 3%,50% 0,55% 3%,60% 0,65% 3%,70% 0,75% 3%,80% 0,85% 3%,90% 0,95% 3%,100% 0,100% 100%,0 100%)"></div>',
          'left:25%;top:72%;width:50%;height:25%;'
        ),
        3
      ),
    `P.escenaFoto(tl,'#horno',{titulo:'El pan toma color',rotulo:'PANADERÍA · LOS AROMOS',duracion:5.5});P.dorar(tl,'#pan',{inicio:.1,duracion:3.9});P.vapor(tl,'#pan',{inicio:1.7,duracion:3.6});P.transformarEn(tl,'#pan',{inicio:4.7,duracion:.8,siguiente:'#mesa',color:'#ad6038'});P.escenaFoto(tl,'#mesa',{inicio:5.1,duracion:5.5,titulo:'Hechas para compartir',rotulo:'EMPANADAS'});P.servir(tl,'#empanada',{inicio:5.1,duracion:1});P.sellar(tl,'#empanada',{inicio:6.1,duracion:1.6});P.dorar(tl,'#empanada',{inicio:7.6,duracion:2.1});P.vapor(tl,'#empanada',{inicio:8.2,duracion:2.2});P.transformarEn(tl,'#empanada',{inicio:9.8,duracion:.8,siguiente:'#fin',color:'#183e35'});P.escenaCierre(tl,'#fin',{inicio:10.2,duracion:4.8,marca:'Los Aromos',dato:'Pan amasado\u00a0·\u00a0Empanadas',llamada:'Ven a probarlos',fondo:'#183e35'});P.sellar(tl,'#bolsa',{inicio:10.8,duracion:1.8});`
  )
}
export function cafeSample(): string {
  return documentHtml(
    scene('puerta', 0, 4.1, background('#183e35') + prop('cartel', '', 'left:12%;top:30%;width:76%;height:18%;'), 1) +
      scene('horario', 3.8, 4.2, background('#a96535') + prop('reloj', '', 'left:30%;top:24%;width:40%;height:22.5%;'), 2) +
      scene('barrio', 7.7, 3.5, '<div id="mapa" data-foto></div>', 3) +
      scene('fin', 10.8, 4.2, prop('taza', cup, 'left:19%;top:71%;width:62%;height:25%;'), 4),
    `P.escenaFoto(tl,'#puerta',{titulo:'Un nuevo café en el barrio',rotulo:'CAFÉ · MUESTRA',duracion:4.1});P.cartelAbierto(tl,'#cartel',{inicio:.6,duracion:2});P.transformarEn(tl,'#cartel',{inicio:3.3,duracion:.8,siguiente:'#horario',color:'#a96535'});P.escenaFoto(tl,'#horario',{inicio:3.8,duracion:4.2,titulo:'De 8:00 a 20:00',rotulo:'TU MOMENTO PARA UN CAFÉ'});P.reloj(tl,'#reloj',{inicio:4,duracion:3.2,desde:8,hasta:20});P.transformarEn(tl,'#reloj',{inicio:7.2,duracion:.8,siguiente:'#barrio',color:'#e5d4b5'});P.escenaFoto(tl,'#barrio',{inicio:7.7,duracion:3.5,titulo:'Av. Siempre Viva 742',rotulo:'DIRECCIÓN DE EJEMPLO'});P.pinMapa(tl,'#mapa',{inicio:7.7,duracion:2.5});P.transformarEn(tl,'#mapa',{inicio:10.5,duracion:.7,siguiente:'#fin',color:'#183e35'});P.escenaCierre(tl,'#fin',{inicio:10.8,duracion:4.2,marca:'Café de barrio',dato:'De 8:00 a 20:00',llamada:'Ven a tomar un café'});P.servir(tl,'#taza',{inicio:10.8,duracion:1});P.vapor(tl,'#taza',{inicio:11.2,duracion:3.6});`
  )
}
const bottle =
  '<div data-parte style="position:absolute;left:28%;top:0;width:44%;height:13%;border-radius:18px 18px 0 0;background:repeating-linear-gradient(90deg,#cad4cf 0 7px,#eff2e9 7px 11px)"></div><div data-parte style="position:absolute;left:20%;top:13%;width:60%;height:81%;border-radius:20% 20% 14% 14%;background:linear-gradient(100deg,#173d34,#488976 45%,#15372e);box-shadow:inset -20px 0 30px #0003"></div><div data-parte style="position:absolute;left:22%;top:39%;width:56%;height:36%;background:#f5e8cc;color:#183e35;display:grid;place-items:center;font:bold 46px Arial;letter-spacing:.12em">ESENCIA</div>'
export function productSample(): string {
  return documentHtml(
    scene('armado', 0, 5.5, background('#153b33') + prop('frasco', bottle, 'left:58%;top:16%;width:30%;height:70%;'), 1) +
      scene(
        'detalle',
        5.1,
        5.5,
        background('#8b4c31') +
          prop(
            'vaso',
            '<div style="position:absolute;inset:0;border:12px solid #f5e8cc88;border-top:0;border-radius:0 0 15% 15%;z-index:2;pointer-events:none"></div>',
            'left:62%;top:27%;width:22%;height:55%;overflow:hidden;border-radius:0 0 15% 15%;'
          ),
        2
      ) +
      scene('fin', 10.2, 4.8, prop('frasco-final', bottle, 'left:63%;top:16%;width:26%;height:70%;'), 3),
    `P.escenaFoto(tl,'#armado',{titulo:'Cada pieza encuentra su lugar',rotulo:'ESENCIA · ESTUDIO DE PRODUCTO',duracion:5.5});P.armar(tl,'#frasco',{inicio:0,duracion:3.6});P.transformarEn(tl,'#frasco',{inicio:4.7,duracion:.8,siguiente:'#detalle',color:'#8b4c31'});P.escenaFoto(tl,'#detalle',{inicio:5.1,duracion:5.5,titulo:'El contenido toma forma',rotulo:'UNA COMPOSICIÓN CON FIGURAS'});P.llenar(tl,'#vaso',{inicio:5.3,duracion:4,color:'#dfac64'});P.transformarEn(tl,'#vaso',{inicio:9.8,duracion:.8,siguiente:'#fin',color:'#183e35'});P.escenaCierre(tl,'#fin',{inicio:10.2,duracion:4.8,marca:'Esencia',dato:'Una idea. Todas sus piezas.',llamada:'Descubre el detalle'});P.servir(tl,'#frasco-final',{inicio:10.2,duracion:1.1});`,
    true
  )
}
export function pieceSample(name: (typeof pieceNames)[number]): string {
  let body = background('#183e35'),
    code = ''
  const options = '{inicio:.2,duracion:3.6}'
  switch (name) {
    case 'dorar':
      body += prop('objeto', bread)
      break
    case 'vapor':
      body += prop('objeto', cup)
      break
    case 'servir':
      body += prop('objeto', bread)
      break
    case 'sellar':
      body += prop('objeto', pastry)
      break
    case 'armar':
      body += prop('objeto', bottle, 'left:25%;top:25%;width:50%;height:40%;')
      break
    case 'llenar':
      body += prop(
        'objeto',
        '<div style="position:absolute;inset:0;border:12px solid #fff9;border-radius:0 0 18% 18%;z-index:2"></div>',
        'left:32%;top:30%;width:36%;height:30%;overflow:hidden;border-radius:0 0 18% 18%;'
      )
      break
    case 'cartelAbierto':
      body += prop('objeto', '', 'left:15%;top:35%;width:70%;height:18%;')
      break
    case 'reloj':
      body += prop('objeto', '', 'left:22%;top:27%;width:56%;height:31.5%;')
      break
    case 'pinMapa':
      body += prop('objeto', '', 'left:0;top:25%;width:100%;height:56.25%;')
      break
    case 'contador':
      body += prop('objeto', '', 'left:10%;top:40%;width:80%;height:15%;font:bold 150px Arial;text-align:center;')
      code = "P.contador(tl,'#objeto',{inicio:.2,duracion:3.6,desde:0,hasta:2490,prefijo:'$'});"
      break
    case 'transformarEn':
      body +=
        prop('objeto', bread) +
        '<div id="siguiente" style="position:absolute;inset:0;background:#b87438;display:grid;place-items:center;font:bold 100px Arial">Para compartir</div>'
      code = "P.transformarEn(tl,'#objeto',{inicio:1.1,duracion:2.3,siguiente:'#siguiente',color:'#b87438'});"
      break
    case 'escenaFoto':
      code = "P.escenaFoto(tl,'#main',{titulo:'Toda la escena cuenta',rotulo:'FIGURA A SANGRE',duracion:4.2});"
      break
    case 'escenaCierre':
      code = "P.escenaCierre(tl,'#main',{marca:'La marca',dato:'El dato que importa',llamada:'Tu siguiente paso',duracion:4.2});"
      break
  }
  if (name !== 'escenaCierre' && name !== 'escenaFoto')
    body += `<h1 style="position:absolute;top:12%;left:9%;font-size:84px;margin:0;z-index:9">${name}</h1><p style="position:absolute;top:85%;left:9%;right:9%;font-size:48px;line-height:1.2">PIEZAS · MUESTRA DE MOVIMIENTO</p>`
  if (!code) code = `P.${name}(tl,'#objeto',${options});`
  return documentHtml(body, code, false, 4.2)
}

export function sceneFormatSample(name: 'escenaFoto' | 'escenaCierre', format: 'cuadrado' | 'horizontal'): string {
  const html = pieceSample(name)
  return format === 'cuadrado'
    ? html.replaceAll('height:1920px', 'height:1080px').replace('data-height="1920"', 'data-height="1080"')
    : html
        .replaceAll('width:1080px', 'width:1920px')
        .replaceAll('height:1920px', 'height:1080px')
        .replace('data-width="1080"', 'data-width="1920"')
        .replace('data-height="1920"', 'data-height="1080"')
}
