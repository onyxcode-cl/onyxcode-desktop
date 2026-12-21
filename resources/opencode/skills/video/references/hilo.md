# El hilo

Estudio opcional de animación abstracta para un lienzo horizontal. La misma superficie se transforma en onda y luego en lazo. Los filamentos, la cámara, la luz y el texto dependen solo del tiempo global. Las formas se construyen en coordenadas tridimensionales, con perspectiva y una secuencia de luces repetible.

Cuando el tema sea distinto, cambia la geometría, el mensaje y el movimiento. Conserva el principio de continuidad entre escenas. Si el pedido requiere fotografía, usa los recursos preparados de la persona o el buscador de la app. Esta pieza no representa un lugar ni un producto físico.

Para reproducir este estudio en HyperFrames usa el siguiente HTML, 1920 × 1080 y 10 segundos. Comprueba los instantes 0, 1.5, 3.5, 5.5, 7.5 y 9.5. Para equipos con poco margen, prueba con 65 filamentos y 192 segmentos antes de ajustar la versión final.

```html
<!doctype html>
<html lang="es">
<meta charset="utf-8">
<title>Lazunox · El hilo</title>
<style>
*{box-sizing:border-box}
body{margin:0;overflow:hidden;background:#040612;color:#f6f6ff}
#main{width:1920px;height:1080px;position:absolute;top:50%;left:50%;transform-origin:0 0;overflow:hidden;font-family:"Helvetica Neue",Arial,sans-serif}
canvas{position:absolute;inset:0}
#sello,#fin{position:absolute;display:flex;align-items:center;letter-spacing:-.045em;font-weight:500;white-space:nowrap}
#sello{top:92px;left:130px;font-size:44px;gap:15px}
#fin{top:436px;left:0;width:100%;justify-content:center;font-size:174px;gap:36px;font-weight:500;letter-spacing:-.046em}
svg{width:1.16em;height:1.16em;flex:none}
h1{position:absolute;margin:0;letter-spacing:-.055em;line-height:1.03;font-weight:400;white-space:nowrap}
em{font-family:"Times New Roman",serif;font-weight:400;letter-spacing:-.06em;font-size:1.13em;color:#c8d5ff}
h1 span,h1 em{display:block}
#inicio{top:315px;left:130px;font-size:210px}
#pasos{top:156px;width:100%;text-align:center;font-size:144px}
#pasos span,#pasos em{display:inline-block}
#hilo{top:365px;left:126px;font-size:159px}
</style>
<div id="main" data-composition-id="main" data-start="0" data-width="1920" data-height="1080" data-duration="10" data-fps="30">
<canvas id="luz" width="1920" height="1080"></canvas>
<div id="sello"><svg viewBox="0 0 32 32" width="52" height="52">
<path fill="#f3f5ff" d="M16 1Q18 1 21 4L27 7Q30 9 29 13L29 19Q30 23 27 25L21 28Q16 34 11 28L5 25Q2 23 3 19L3 13Q2 9 5 7L11 4Q14 1 16 1Z"/>
<path fill="#567cff" d="M8 16 16 8 24 16 16 24Z"/><path fill="#203997" d="M8 16 16 14 24 16 16 24Z"/><path fill="#192569" d="M16 14 24 16 16 24Z"/><path fill="#98b4ff" d="M8 16 16 8 16 14Z"/></svg>Lazunox</div>
<h1 id="inicio"><span>Una</span><em>idea.</em></h1>
<h1 id="pasos"><span>Cientos de</span> <em>pasos.</em></h1>
<h1 id="hilo"><span>Sin perder</span><em>el hilo.</em></h1>
<div id="fin">Lazunox</div>
</div>
<script src="assets/vendor/gsap.min.js"></script>
<script>
(() => {
  const $ = id => document.getElementById(id)
  const W=1920,H=1080,c=$('luz').getContext('2d',{alpha:false})
  $('fin').prepend($('sello').firstElementChild.cloneNode(true))
  function fit(){
    const k=Math.min(innerWidth/W,innerHeight/H)
    $('main').style.transform='scale('+k+') translate(-50%,-50%)'
  }
  addEventListener('resize',fit);fit()
  const {sin,cos,PI,exp,abs,pow}=Math, tau=2*PI
  const mix=(a,b,t)=>a+(b-a)*t
  function ease(x){x=Math.max(0,Math.min(1,x));return x*x*x*(x*(x*6-15)+10)}
  function smooth(a,b,t){return ease((t-a)/(b-a))}
  function glow(x,y,r,rgb,alpha){
    const g=c.createRadialGradient(x,y,0,x,y,r)
    g.addColorStop(0,'rgba('+rgb+','+alpha+')')
    g.addColorStop(.36,'rgba('+rgb+','+(.41*alpha)+')')
    g.addColorStop(1,'rgba('+rgb+',0)')
    c.fillStyle=g;c.fillRect(x-r,y-r,2*r,2*r)
  }
  let seed=381
  const rand=()=>(seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296
  const specks=Array.from({length:560},()=>[rand()*W,rand()*H,rand(),rand()*tau])
  function type(id,inA,inB,outA,outB,t){
    Array.from($(id).children).forEach((el,i)=>{
      let a=smooth(inA,inB,t-i*.085),b=smooth(outA,outB,t-i*.055)
      el.style.opacity=a*(1-b)
      el.style.transform='translateY('+(74*(1-a)-60*b-10*(t-inB))+ 'px)'
      el.style.filter='blur('+((1-a+b)*13)+'px)'
    })
  }
  // Una superficie cerrada, una onda abierta y un ocho comparten el mismo parámetro.
  // Cada filamento se proyecta desde el espacio de la escena y conserva su identidad.
  function draw(t){
    const wave=smooth(1.65,3.02,t)-smooth(4.14,5.46,t)
    const infinity=smooth(4.14,5.46,t),end=smooth(7.06,8.58,t)
    const spiral=1-wave-infinity
    const fold=smooth(7.08,7.92,t),burst=smooth(7.84,8.77,t)
    const x0=mix(1320*spiral+960*wave+1360*infinity,960,end)
    const y0=530+147*wave+10*end
    const zoom=1-.066*spiral+.046*sin(t*2.3)-.79*fold+2.05*burst+.19*end*(t-8.7)
    const turn=.53*t+.45*sin(t*1.28)+1.3*fold
      c.globalCompositeOperation='source-over'
    c.fillStyle='#040611';c.fillRect(0,0,W,H)
    c.globalCompositeOperation='lighter'
    glow(x0-130*zoom,y0-110,860,'26,53,168',.31)
    glow(x0+200,y0+180,670,'76,26,159',.31)
    glow(x0+130*cos(t),y0-190*sin(t),500,'38,87,220',.21)
    for(const [x,y,d,p] of specks){
      let u=(x+t*15*d+11*cos(p+t))%W,v=y+14*sin(t*.68+p)
      const s=1.05*d+.25
      c.fillStyle='rgba(169,194,255,'+(.09+.36*d*d*(.52+.47*sin(p+2*t)))+')'
      c.fillRect(u,v,s,s)
    }
    const N=288,M=127
    const sections=[]
    for(let j=0;j<=N;j++){
      const h=j/N,u=tau*h-PI, a=u+turn
      const r=298+68*sin(3*u+1.38*t)+31*cos(2*u-.94*t)
      const X=r*cos(a),Y=r*sin(a),Z=162*cos(3*u+1.38*t)+63*sin(u-t)
      const tilt=.66+.20*cos(.94*t)
      const y=Y*cos(tilt)-Z*sin(tilt),z=Y*sin(tilt)+Z*cos(tilt)
      const twist=2*u+.77*t+.45*sin(3*u+t)
      const wx=1320*(2*h-1),wy=104*sin(2*u-2.4*t)+47*sin(3*u+t)
      const ix=345*sin(u),iy=189*sin(2*u+.08*sin(t))-.28*ix
      const x=X*spiral+wx*wave+ix*infinity
      const yy=y*spiral+wy*wave+iy*infinity
      const zz=z*spiral+90*wave*sin(2*u-t)+143*cos(u)*infinity
      const ex=151*cos(a)*cos(twist)*spiral+24*sin(3*u+t)*wave+68*cos(u+turn)*infinity
      const ey=149*(sin(a)*cos(twist)*cos(tilt)-sin(twist)*sin(tilt))*spiral
        +wave*(167*cos(1.5*u-1.4*t)+47)+infinity*(106*cos(3*u-t)+39)
      const ez=147*sin(twist)*spiral+131*wave*sin(u+1.2*t)+93*sin(3*u+t)*infinity
      const shine=.5+.5*cos(3*u-2.1*t)
      sections.push({x,y:yy,z:zz,ex,ey,ez,shine,w:sin(4*u-1.6*t),u})
    }
    const glints=[]
    // Iluminación por bandas, con costuras de luz fina y un borde cálido.
    for(let i=0;i<M;i++){
      const v=i/(M-1),s=2*v-1
      const soft=.53+.47*cos(8*v+1.4*t)
      const hot=exp(-pow((v-.815)*18,2))
      const edge=exp(-pow((v-.965)*50,2))+exp(-pow((v-.028)*42,2))
      const fiber=.64+.32*cos(i*1.37)
      const layer=(1-.78*end)*fiber
      const points=[]
      for(let j=0;j<=N;j++){
        const q=sections[j]
        const curl=(1-s*s)*(60*q.w+9*sin(6*q.u+t))
        const z=q.z+s*q.ez+curl
        const perspective=1550/(1550-z)
        const x=(q.x+s*q.ex+curl*.39)*perspective
        const y=(q.y+s*q.ey+curl*.66+wave*24*sin(5*s+q.u+t))*perspective
        const px=x0+zoom*(x*cos(fold*1.86)-y*sin(fold*1.86))
        const py=y0+zoom*(x*sin(fold*1.86)+y*cos(fold*1.86))
        points.push([px,py,z])
      }
      for(let k=0;k<N;k+=8){
        const q=sections[k+4],p=points[k+4]
        const beam=pow(.5+.5*sin(q.u*3-t*2.8+v*4),7)
        const lit=Math.max(.09,Math.min(1.3,.59+p[2]/480+.27*q.shine))
        const a=layer*(.21+.36*beam+.28*edge+.18*hot+.07*soft)*lit
        c.lineWidth=(i%11===0?1.95:1.1)+1.2*edge
        c.strokeStyle='rgba('+(32+66*soft+106*beam+176*hot+99*edge)+','+
          (68+85*(1-v)+95*beam+68*hot+97*edge)+','+(246-134*hot+14*beam)+','+a+')'
        c.beginPath();c.moveTo(points[k][0],points[k][1])
        for(let m=k+1;m<=k+8;m++) c.lineTo(points[m][0],points[m][1])
        c.stroke()
      }
      if(i%3===0){
        const p=((t*.18+v*1.77+.03*sin(7*v+t))%1)*N
        const j=Math.floor(p)
        glints.push([mix(points[j][0],points[j+1][0],p-j),mix(points[j][1],points[j+1][1],p-j),v])
      }
    }
    for(const [x,y,v] of glints){
      const a=(.51+.46*cos(8*v+2*t))*(1-end)
      glow(x,y,23,'92,150,255',.55*a)
      glow(x,y,5,'252,250,255',a)
    }
    const flash=exp(-pow((t-7.98)*4.6,2))
    glow(960,540,680,'104,142,255',.72*flash)
    glow(960,540,235,'226,238,255',flash)
    c.globalCompositeOperation='source-over'
    glow(960,540,770,'4,6,17',end*.94)
    $('sello').style.opacity=1-smooth(1.74,2.25,t)+smooth(4.55,5.22,t)-smooth(7.1,7.62,t)
    type('inicio',-1,-.27,1.73,2.25,t)
    type('pasos',2.27,2.92,4.11,4.62,t)
    type('hilo',4.81,5.47,7.02,7.53,t)
    const f=smooth(7.96,8.72,t)
    $('fin').style.opacity=f
    $('fin').style.transform='scale('+(.76+.24*f+.023*(t-8.8))+')'
    $('fin').style.filter='blur('+((1-f)*18)+'px)'
  }
  window.lazunoxFrame=draw
  draw(0)
  const tl=gsap.timeline({paused:true})
  tl.to({},{duration:10,ease:'none'},0)
  window.__timelines={main:tl}
})()
</script>
</html>
```
