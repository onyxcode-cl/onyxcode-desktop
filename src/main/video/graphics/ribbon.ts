/** Superficie de hebras en perspectiva. Las curvas son funciones fijas, nunca código del modelo. */
export const ribbonSource = String.raw`
function drawRibbon(c, w, h, t, colors, from, to, k) {
  const {PI,cos,sin,sqrt,min,max,pow,abs,floor}=Math, TAU=2*PI, N=256
  const noise=x=>{const f=sin(x*12.781+1.94)*43873.21;return f-floor(f)}
  const clamp=x=>max(0,min(1,x)), lerp=(a,b,t)=>a+(b-a)*t
  const rgb=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16))
  const C=rgb(colors[2]),B=rgb(colors[3])
  const fondo=rgb(colors[0]),dark=fondo[0]+fondo[1]+fondo[2]<360
  const q=k*(1-k)*4
  c.save()
  c.scale(w/1000,h/900)
  if(dark)c.globalCompositeOperation='lighter'
  const glow=(x,y,r,color,a)=>{
    const g=c.createRadialGradient(x,y,0,x,y,r)
    g.addColorStop(0,'rgba('+color+','+a+')')
    g.addColorStop(.56,'rgba('+color+','+a*.2+')')
    g.addColorStop(1,'rgba('+color+',0)')
    c.fillStyle=g
    c.fillRect(x-r,y-r,2*r,2*r)
  }
  glow(0,0,790,C,.19)
  glow(-130*sin(t),116*cos(t),410,B,.14)
  function spiral(u,t){return [cos(u)+0.55*cos(3*u+0.7*t),sin(u)+0.55*sin(3*u+0.7*t),0.41*cos(3*u+0.7*t)]}
  function wave(u,t){return [u/Math.PI-1,cos(2*u+0.8*t)+0.23*sin(4*u+0.7*t),0.69*sin(2*u+0.8*t)]}
  function infinity(u,t){return [cos(u),-sin(2*u),0.51*cos(2*u+0.7*t)]}
  function halo(u,t){return [cos(u)-0.04*cos(2*u+0.7*t),sin(u)-0.04*sin(2*u+0.7*t),0.38*cos(2*u+0.7*t)]}

  // En las curvas cerradas la torsión se une exactamente en 0 y 2π.
  const curves={
    espiral:[spiral,220,213,275,114,3.2,8],
    onda:[wave,457,140,242,115,3.4,5],
    infinito:[infinity,360,202,315,108,1.6,0],
    halo:[halo,382,299,216,66,3.6,18],
    orbita:[(u,t)=>[cos(u),sin(u),.78*sin(u+t)],364,140,300,90,2.3,30],
    flor:[(u,t)=>{const r=.8+.24*cos(5*u-t);return [r*cos(u),r*sin(u),.55*sin(5*u-t)]},295,285,258,85,5,6],
    nudo:[(u,t)=>[sin(u)+1.8*sin(2*u),cos(u)-1.8*cos(2*u),.65*sin(3*u+t)],117,108,312,80,3.6,34],
    vortice:[(u,t)=>[cos(u)*cos(3*u+t*.3),sin(u)*cos(3*u+t*.3),sin(3*u+t*.3)],300,280,233,86,4,17]
  }
  function scene(shape,u,t){
    const [curve,w,h,depth,amp,twist,tilt]=curves[shape]
    const [x,y,z]=curve(u,t)
    const az=-tilt*PI/180+.081*sin(1.12*t)+(['espiral','orbita','flor','nudo'].includes(shape)?.34*t:0)
    const a=cos(az),b=sin(az),m=.966+.041*sin(t*.92),X=x*w*m,Y=y*h*m
    const dep=z*depth+57*sin(u+t),p=f/(f-dep)
    const wave=shape==='onda',length=wave?pow(max(.001,sin(u*.5)),.76):1
    return [p*(a*X-b*Y),p*(a*Y+b*X),dep,p*amp*length,
      (wave?u*twist:Math.round(twist)*u+(twist-Math.round(twist))*sin(u))+t*1.8+.76*sin(2*u-t),wave?min(1,length*1.9):1]
  }
  const a=from,b=to,cx=0,cy=0,n=124,f=1850
  const pts=[]
  for(let j=0;j<=N;j++){
    const u=TAU*j/N,first=scene(a,u,t),second=k?scene(b,u,t):first
    const s=first.map((v,i)=>lerp(v,second[i],k))
    // Interpolar el vector tangente mantiene la costura cerrada al cambiar de torsión.
    s[4]=lerp(cos(first[4]),cos(second[4]),k)
    s[6]=lerp(sin(first[4]),sin(second[4]),k)
    s[0]+=q*107*sin(2*u+.9*t);s[1]+=q*155*cos(u+t)
    pts.push(s)
  }
  // Paralelas en el plano de la cámara, profundidad y torsión alrededor de la curva.
  const strips=pts.map(([x,y,z,width,cc,vis,ss],j)=>{
    const closed=abs(pts[0][0]-pts[N][0])<.01;const m=pts[j===0&&closed?N-1:max(0,j-1)],p=pts[j===N&&closed?1:min(N,j+1)],dx=p[0]-m[0],dy=p[1]-m[1],norm=sqrt(dx*dx+dy*dy+.01)
    const u=TAU*j/N,ax=-dy/norm,ay=dx/norm
    const a=width*(.2+.82*cc),bw=width*ss,depth=width*.68*ss
    const ob=26*cos(3*u-t*.81),v=.65+.35*cos(2*u-t*1.4)
    const seam=1-.18*pow(cos(.5*u),96)
    return {x,y,z,ax,ay,a,bw,depth,ob,v,u,vis:vis*seam,glow:pow(.5+.5*cos(3*u-2.6*t+.7*sin(u)),9)}
  })
  for(let j=0;j<N;j+=7){
    const p=strips[j]
    glow(p.x,p.y,177,C,(.032+.095*p.glow)*p.vis)
    glow(p.x,p.y,80,B,.054*p.vis)
  }
  const dots=[],X=new Float32Array(N+1),Y=new Float32Array(N+1),Z=new Float32Array(N+1)

  for(let i=0;i<n;i++){
    const r=(i*.61803398875)%1,v=2*r-1,v2=1-v*v

    const h=noise(i+17),extrude=(h-.5)*.13,edge=pow(abs(v),8),warp=.35*sin(v*3.8+t*.86)
    const fine=i%13===0,white=i%23===0
    for(let j=0;j<=N;j++){
      const p=strips[j]
      const tran=p.a*v+p.bw*(v2*warp+extrude)+p.ob*v2*p.vis
      const e=p.depth*v,pers=f/(f-e)
      X[j]=cx+(p.x-cx+tran*p.ax)*pers
      Y[j]=cy+(p.y-cy+tran*p.ay)*pers
      Z[j]=p.z+e
    }
    const blue=.5+.5*sin(4*v+.8*t),ar=lerp(C[0],B[0],blue),ag=lerp(C[1],B[1],blue), ab=lerp(C[2],B[2],blue)
    const alpha=(.15+.14*h+.22*edge+.18*fine)
    c.lineWidth=(white?1.7:fine?1.26:.87)+edge*.9
    for(let j=0;j<N;j+=8){
      const p=strips[j+4]
      const lit=pow(.5+.5*cos(p.u*3-2.65*t+4.4*v),12)
      const intensity=clamp(.6+Z[j+4]/480+.18*p.v)
      const glint=(dark?1:-.34)*(130*lit+68*edge+44*fine+97*white)
      const weight=alpha*(.18+intensity)*p.vis*(.69+.38*lit+.26*p.glow)
      c.strokeStyle='rgba('+(ar+glint)+','+(ag+glint*1.2)+','+(ab+glint)+','+weight+')'
      c.beginPath();c.moveTo(X[j],Y[j])
      for(let m=j+1;m<=j+8;m++)c.lineTo(X[m],Y[m])
      c.stroke()
    }
    if(i%2===0){
      const cursor=(noise(i*9+2)+t*(.068+.059*h))%1*N
      const j=floor(cursor),l=cursor-j
      dots.push([lerp(X[j],X[j+1],l),lerp(Y[j],Y[j+1],l),strips[j].vis*pow(.5+.5*cos(i+2*t),2)*(.7+h*.55)])
    }
  }
  for(const [x,y,a] of dots){
    glow(x,y,26,C,a*.69);glow(x,y,6,B,a*.98);glow(x,y,3,'252,254,255',a)
  }

  c.restore()
}
`
