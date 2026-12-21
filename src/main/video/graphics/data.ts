/**
 * Cifras de la persona en una escena de grafica: barras, línea o cifra grande.
 * Las formas se dibujan en el lienzo; los números y etiquetas son texto del DOM, así la revisión de
 * «Dato que la persona no dio» y la de legibilidad los leen igual que cualquier otro texto.
 * Los valores aparecen completos o no aparecen: nunca hay un número intermedio en pantalla.
 */
export const dataSource = String.raw`
function dataGeometry(s,box){
  const d=s.data,n=d.values.length,short=Math.min(W,H)
  const left=box.x-box.w/2,top=box.y-box.h/2
  if(d.kind==='cifra'){
    // La cifra cabe dentro del anillo: unos 0,6 em por carácter en una tipografía de palo pesada.
    const chars=Math.max(2,Array.from(d.values[0].text).length)
    return {kind:'cifra',left,top,w:box.w,h:box.h,size:Math.min(short*(portrait?.2:.17),Math.min(box.w,box.h)*.92*.78/(chars*.6))}
  }
  // Espacio para el valor encima y la etiqueta debajo; el resto es la altura útil de las barras.
  const valueSize=short*(portrait?.05:.046),labelSize=short*(portrait?.04:.036)
  const head=valueSize*1.6,foot=labelSize*2.1
  const plot={x:left+box.w*.04,y:top+head,w:box.w*.92,h:Math.max(10,box.h-head-foot)}
  const max=Math.max(...d.values.map(v=>Math.max(0,v.value)),1e-9)
  const slot=plot.w/n
  const points=d.values.map((v,i)=>({x:plot.x+slot*(i+.5),y:plot.y+plot.h*(1-Math.max(0,v.value)/max),v}))
  return {kind:d.kind,plot,slot,points,valueSize,labelSize}
}
function makeData(s,box){
  if(!s.data)return null
  const g=dataGeometry(s,box),holder=node('div',root),labels=[]
  Object.assign(holder.style,{position:'absolute',left:'0px',top:'0px',width:W+'px',height:H+'px',color:s.colors[1],pointerEvents:'none'})
  const put=(text,x,y,size,weight,anchor)=>{
    const el=node('div',holder,text)
    Object.assign(el.style,{position:'absolute',left:x+'px',top:y+'px',fontSize:size+'px',fontWeight:weight,lineHeight:1.1,whiteSpace:'nowrap',
      transform:'translate(-50%,'+(anchor==='bottom'?'-100%':'0')+')',fontVariantNumeric:'tabular-nums',letterSpacing:'-.02em'})
    return el
  }
  if(g.kind==='cifra'){
    const v=s.data.values[0]
    labels.push({el:put(v.text,g.left+g.w/2,g.top+g.h*.5,g.size,800,'bottom'),at:.25})
    labels.push({el:put(v.label,g.left+g.w/2,g.top+g.h*.53,Math.min(W,H)*(portrait?.05:.045),600,'top'),at:.45})
  }else{
    g.points.forEach((p,i)=>{
      labels.push({el:put(p.v.text,p.x,p.y-g.valueSize*.35,g.valueSize,800,'bottom'),at:i/g.points.length*.5+.42})
      labels.push({el:put(p.v.label,p.x,g.plot.y+g.plot.h+g.labelSize*.45,g.labelSize,600,'top'),at:.1})
    })
    // Etiquetas largas se reducen hasta caber en su columna, sin pisar a la vecina.
    labels.forEach(({el})=>{const room=g.slot*.94;const w=el.scrollWidth;if(w>room)el.style.fontSize=(parseFloat(el.style.fontSize)*room/w)+'px'})
  }
  return {holder,labels,geometry:g}
}
function drawData(view,s,progress,alpha){
  if(!view||alpha<=0)return
  const g=view.geometry,ink=s.colors[1],main=s.colors[2],accent=s.colors[3]
  c.save()
  c.globalAlpha=alpha
  if(g.kind==='cifra'){
    const r=Math.min(g.w,g.h)*.46*ease(progress/.6)
    c.strokeStyle=main;c.lineWidth=Math.max(6,Math.min(W,H)*.012);c.lineCap='round'
    c.beginPath();c.arc(g.left+g.w/2,g.top+g.h*.47,r,-Math.PI/2,-Math.PI/2+Math.PI*2*ease(progress))
    c.stroke()
    c.globalAlpha=alpha*.16;c.fillStyle=main
    c.beginPath();c.arc(g.left+g.w/2,g.top+g.h*.47,r,0,Math.PI*2);c.fill()
  }else{
    const base=g.plot.y+g.plot.h
    c.strokeStyle=ink;c.globalAlpha=alpha*.35;c.lineWidth=Math.max(2,Math.min(W,H)*.003)
    c.beginPath();c.moveTo(g.plot.x,base);c.lineTo(g.plot.x+g.plot.w,base);c.stroke()
    c.globalAlpha=alpha
    const n=g.points.length
    if(g.kind==='barras'){
      g.points.forEach((p,i)=>{
        const f=ease((progress-i/n*.5)/.5),bw=g.slot*.62,h=(base-p.y)*f,x=p.x-bw/2,y=base-h,rad=Math.min(bw*.18,h/2)
        c.fillStyle=i===n-1?accent:main
        c.beginPath();c.moveTo(x,base);c.lineTo(x,y+rad);c.quadraticCurveTo(x,y,x+rad,y);c.lineTo(x+bw-rad,y);c.quadraticCurveTo(x+bw,y,x+bw,y+rad);c.lineTo(x+bw,base);c.closePath();c.fill()
      })
    }else{
      const reach=ease(progress)*(n-1)
      c.strokeStyle=main;c.lineWidth=Math.max(6,Math.min(W,H)*.01);c.lineJoin='round';c.lineCap='round'
      c.beginPath()
      g.points.forEach((p,i)=>{
        if(i>Math.ceil(reach))return
        const q=i<=reach?p:{x:mix(g.points[i-1].x,p.x,reach-i+1),y:mix(g.points[i-1].y,p.y,reach-i+1)}
        i?c.lineTo(q.x,q.y):c.moveTo(q.x,q.y)
      })
      c.stroke()
      g.points.forEach((p,i)=>{
        if(i>reach+1e-6)return
        c.fillStyle=i===n-1?accent:main
        c.beginPath();c.arc(p.x,p.y,Math.max(9,Math.min(W,H)*.016),0,Math.PI*2);c.fill()
      })
    }
  }
  c.restore()
}
function poseData(view,s,t,k){
  if(!view)return
  const progress=unit((t-s.start-.15)/Math.min(1.8,(s.end-s.start)*.5))
  view.holder.style.display=k>0?'block':'none'
  view.labels.forEach(({el,at})=>{el.style.opacity=k*ease((progress-at)/.2)})
  return progress
}
`
