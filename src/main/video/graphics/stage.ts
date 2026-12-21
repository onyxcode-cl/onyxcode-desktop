/** Runtime local. Todas las posiciones y transiciones se reconstruyen desde el tiempo absoluto. */
export const stageSource = String.raw`
const {scenes,duration,brand,fast}=score
const root=document.querySelector('main'), canvas=document.querySelector('canvas')
const W=canvas.width,H=canvas.height, portrait=W<H,square=W===H,compact=W<=H
const c=canvas.getContext('2d',{alpha:false})
const mix=(a,b,k)=>a+(b-a)*k, unit=v=>Math.max(0,Math.min(1,v))
const ease=v=>{const x=unit(v);return x*x*x*(10+x*(-15+6*x))}
const box=(x,y,w,h)=>({x:x*W,y:y*H,w:w*W,h:h*H})
const center=portrait?.468:.5
const speed=fast?1.38:1
function layout(s){
  const right=s.position==='derecha',mid=s.position==='centro'
  const full=!s.data&&(s.style==='tipografia'||(mid&&s.style==='luz'&&s.shape==='halo'&&!compact&&s.title.length<=16&&!s.detail))
  if(full){
    const big=s.style==='tipografia'
    const frame=portrait?box(center,.428,.768,.49):box(.5,.5,big?.83:.57,big?.67:.35)
    const art=portrait?box(center,.427,.96,.58):box(.5,.5,.98,.98)
    return {frame,art,full,align:mid?'center':right?'right':'left'}
  }
  const align=mid?'center':right?'right':'left'
  if(compact){
    const frame=portrait?box(center,.267,.742,.217):box(.5,.242,.836,.226)
    const art=portrait?box(center,.665,.86,.5):box(.5,.652,.79,.48)
    return {frame,art,align}
  }
  // Un gráfico centrado necesita ancho para sus columnas y etiquetas: ocupa el alto restante bajo el título.
  return {frame:box(mid?.5:right?.735:.265,mid?.21:.503,mid?.82:.401,mid?.26:.61),
    art:s.data&&mid?box(.5,.655,.72,.6):box(mid?.5:right?.282:.718,mid?.66:.503,mid?.52:.464,mid?.55:.766),align}
}
function node(tag,parent,text){
  const el=document.createElement(tag)
  if(text)el.textContent=text
  parent.appendChild(el)
  return el
}
function makeCopy(s){
  const {frame,align,full}=layout(s)
  const copy=node('section',root),title=node('h1',copy),parts=[]
  const serif=s.type==='editorial',mono=s.type==='mono'
  const kine=s.style==='tipografia'
  const mainFont=mono?'"Space Mono", monospace':kine?'"Archivo Black", Inter, sans-serif':s.style==='geometrico'?'"Outfit", Inter, sans-serif':'Inter, Arial, sans-serif'
  Object.assign(copy.style,{color:s.colors[1],left:(frame.x-frame.w/2)+'px',top:frame.y+'px',width:frame.w+'px',textAlign:align})
  Object.assign(title.style,{fontFamily:mainFont,fontWeight:kine||mono?400:serif?500:700,letterSpacing:mono?'-.036em':'-.052em'})
  const words=s.title.split(/\s+/)
  words.forEach((word,i)=>{
    if(i)title.appendChild(document.createTextNode(' '))
    const el=node(serif&&i===words.length-1&&i>0?'em':'span',title,word)
    if(word.length<=18)Object.assign(el.style,{display:'inline-block',whiteSpace:'nowrap'})
    parts.push(el)
  })
  const detail=s.detail?node('p',copy,s.detail):null
  const size=Math.min(W,H)
  // El detalle lleva a menudo el dato (cifras, horarios): 56 px en vertical, 48 en cuadrado y horizontal (a 1080 px de lado corto).
  if(detail)Object.assign(detail.style,{fontSize:(size*(portrait?.052:.044))+'px',marginTop:(.024*size)+'px',lineHeight:1.25})
  function fit(){
    // La carga tardía de fuentes puede ocurrir durante otro plano o en mitad de una entrada.
    const display=copy.style.display, transforms=parts.map(part=>part.style.transform)
    copy.style.display='block'
    copy.style.visibility='hidden'
    parts.forEach(part=>part.style.transform='none')
    let lo=12,hi=size*(full?.211:square?.121:portrait?.144:.176)
    for(let i=0;i<10;i++){
      const pt=(lo+hi)/2
      title.style.fontSize=pt+'px'
      if(copy.offsetHeight<=frame.h && copy.scrollWidth<=frame.w+1)lo=pt
      else hi=pt
    }
    title.style.fontSize=Math.floor(lo)+'px'
    parts.forEach((part,i)=>part.style.transform=transforms[i])
    copy.style.display=display
    copy.style.visibility=''
  }
  return {s,copy,title,parts,detail,fit,frame}
}
// Cada capa conserva la fase en el corte aunque se cambie su velocidad.
const clocks=[]
for(const s of scenes)s.layers.forEach((l,i)=>{
  l.phase=clocks[i]??0
  clocks[i]=l.phase+(s.end-s.start)*(l.velocidad??1)
})
const copies=scenes.map(makeCopy)
const views=scenes.map(s=>makeData(s,layout(s).art))
const logo=brand?node('aside',root,brand):null
if(logo)Object.assign(logo.style,{maxWidth:(portrait?.74:.85)*W+'px',whiteSpace:'nowrap',left:(portrait?.092:.068)*W+'px',top:(portrait?.11:square?.054:.061)*H+'px',fontSize:Math.min(W,H)*(square?.031:.036)+'px'})
function fit(){
  copies.forEach(v=>v.fit())
  if(logo) {
    const maxSize=Math.min(W,H)*(square?.031:.036)
    logo.style.fontSize=maxSize+'px'
    if(logo.scrollWidth>logo.clientWidth)logo.style.fontSize=Math.floor(maxSize*logo.clientWidth/logo.scrollWidth)+'px'
  }
}
fit()
document.fonts.ready.then(fit)
document.fonts.addEventListener('loadingdone',fit)
function pose(v,t,enter,exit){
  const {s,copy,parts,detail,frame}=v
  const k=enter*(1-exit),e=s.entrance,dir=s.position==='derecha'?-1:1
  const offset=(1-enter)-exit
  const drift=(t-s.start)/(s.end-s.start)
  copy.style.opacity=k
  copy.style.filter=e==='enfoque'&&k<.998?'blur('+((1-k)*15)+'px)':'none'
  const x=e==='deslizar'?dir*offset*frame.w*.064:0
  const y=e==='subir'?offset*52:offset*11
  const scale=.99+(.01*drift)-(e==='enfoque'?.065:.018)*(1-enter)
  copy.style.transform='translate('+x+'px,calc(-50% + '+y+'px)) scale('+scale+')'
  if(e==='letras')parts.forEach((part,i)=>{
    const f=ease((enter-i/parts.length*.45)/.55)
    part.style.opacity=f
    part.style.transform='translateY('+((1-f)*.43)+'em) rotate('+((f-1)*3)+'deg)'
  })
  if(detail)detail.style.opacity=ease((enter-.26)/.74)
}
const layerPos=(l,art)=>({x:l.x===undefined?art.x:l.x*W,y:l.y===undefined?art.y:l.y*H,w:art.w*(l.escala??1),h:art.h*(l.escala??1)})
function drawLayer(s,l,t,alpha,box,shape=s.shape,k=0){
  if(!alpha)return
  c.save()
  c.translate(box.x,box.y)
  c.globalAlpha=alpha*(l.opacidad??1)
  const palette=l.color?[s.colors[0],s.colors[1],l.color,s.colors[3]]:s.colors
  const time=(l.phase+(t-s.start)*(l.velocidad??1))*speed
  // En vertical la onda, que es apaisada, se dibuja de pie: ocupa el alto en lugar de dejar una franja vacía.
  if(l.tipo==='filamentos'&&portrait&&s.shape==='onda'&&shape==='onda'){c.rotate(Math.PI/2);drawRibbon(c,box.h,box.w,time,palette,s.shape,shape,k)}
  else if(l.tipo==='filamentos')drawRibbon(c,box.w,box.h,time,palette,s.shape,shape,k)
  else drawArt(c,l.tipo,box.w,box.h,time,palette)
  c.restore()
}
function scene(s,t,alpha,shift=0){
  if(alpha<=0)return
  const {art}=layout(s)
  c.save()
  c.translate(shift,0)
  const view=views[scenes.indexOf(s)]
  // Detrás del gráfico, el arte de la escena sigue moviéndose muy tenue: hay movimiento continuo sin competir con las cifras.
  for(const l of s.layers)drawLayer(s,l,t,view?alpha*.2:alpha,layerPos(l,art))
  if(view)drawData(view,s,unit((t-s.start-.15)/Math.min(1.8,(s.end-s.start)*.5)),alpha)
  c.restore()
}
function paint(bg,a=1){
  c.globalAlpha=a;c.fillStyle=bg;c.fillRect(0,0,W,H);c.globalAlpha=1
}
function frame(t){
  t=Math.min(duration,Math.max(0,t))
  let i=0
  while(i+1<scenes.length && t>=scenes[i].end)i++
  const current=scenes[i],fade=fast?.235:.375
  const incoming=i>0&&t<current.start+fade
  const j=incoming?i-1:i
  const a=scenes[j],b=scenes[j+1]??a
  const transition=b.transition
  const k=a===b?0:transition==='corte'?Number(t>=b.start):ease((t-b.start+fade)/(2*fade))
  paint(a.colors[0])
  if(k===0)scene(a,t,1)
  else if(transition==='barrido'){
    scene(a,t,1,-.12*W*k)
    c.save()
    c.beginPath();c.rect(W*(1-k),0,W*k,H);c.clip()
    paint(b.colors[0]);scene(b,t,1,.15*W*(1-k))
    c.restore()
  }else{
    paint(b.colors[0],k)
    if(transition==='morfosis'&&!a.data&&!b.data&&a.layers.length===1&&b.layers.length===1&&a.layers[0].tipo==='filamentos'&&b.layers[0].tipo==='filamentos'){
      const p=layerPos(a.layers[0],layout(a).art),r=layerPos(b.layers[0],layout(b).art)
      const area={x:mix(p.x,r.x,k),y:mix(p.y,r.y,k),w:mix(p.w,r.w,k),h:mix(p.h,r.h,k)}
      const blend=(v,w)=>'#'+[1,3,5].map(i=>Math.round(mix(parseInt(v.slice(i,i+2),16),parseInt(w.slice(i,i+2),16),k)).toString(16).padStart(2,'0')).join('')
      const layer={tipo:'filamentos',phase:b.layers[0].phase,opacidad:mix(a.layers[0].opacidad??1,b.layers[0].opacidad??1,k),velocidad:mix(a.layers[0].velocidad??1,b.layers[0].velocidad??1,k)}
      const colors=a.colors.map((v,i)=>blend(i===2?a.layers[0].color??v:v,i===2?b.layers[0].color??b.colors[i]:b.colors[i]))
      drawLayer({...a,colors,start:b.start},layer,t,1,area,b.shape,k)
    }else{scene(a,t,1-k);scene(b,t,k)}
  }
  copies.forEach((v,n)=>{
    const s=v.s,next=scenes[n+1]
    const enter=n===0||s.transition==='corte'?Number(t>=s.start):ease((t-s.start)/fade)
    const exit=!next?0:next.transition==='corte'?Number(t>=s.end):ease(1+(t-s.end)/fade)
    if(!enter||exit>=1){v.copy.style.display='none';poseData(views[n],s,t,0);return}
    v.copy.style.display='block'
    pose(v,t,enter,exit)
    poseData(views[n],s,t,enter*(1-exit))
  })
  if(logo){
    logo.style.color=current.colors[1]
    logo.style.opacity=current.title===brand?'0':'1'
  }
}
window.lazunoxFrame=frame
const tl=gsap.timeline({paused:true})
tl.to({},{duration,ease:'none'},0)
window.__timelines={main:tl}
frame(0)
`
