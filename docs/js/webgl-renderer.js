import { Side, Kind, Plane, Outcome, GeneralComponent, BOARD_HEIGHT, BOARD_WIDTH, solidIndex } from "./engine.js?v=king-mate-clock";

const TAU = Math.PI * 2;
const vec = (x=0,y=0,z=0)=>({x,y,z});
const add=(a,b)=>vec(a.x+b.x,a.y+b.y,a.z+b.z), sub=(a,b)=>vec(a.x-b.x,a.y-b.y,a.z-b.z);
const mul=(a,n)=>vec(a.x*n,a.y*n,a.z*n), dot=(a,b)=>a.x*b.x+a.y*b.y+a.z*b.z;
const cross=(a,b)=>vec(a.y*b.z-a.z*b.y,a.z*b.x-a.x*b.z,a.x*b.y-a.y*b.x);
const norm=a=>{const n=Math.hypot(a.x,a.y,a.z)||1;return mul(a,1/n)};
const color=(r,g,b,a=255)=>[r/255,g/255,b/255,a/255];
const shade=(c,n)=>[Math.min(1,c[0]*n),Math.min(1,c[1]*n),Math.min(1,c[2]*n),c[3]];
const alpha=(c,n)=>[c[0],c[1],c[2],c[3]*n];
const rotateX=(p,a)=>vec(p.x,p.y*Math.cos(a)-p.z*Math.sin(a),p.y*Math.sin(a)+p.z*Math.cos(a));
const insideBoard = (x,y,z) => x>=0&&x<BOARD_WIDTH&&y>=0&&y<BOARD_WIDTH&&z>=0&&z<BOARD_HEIGHT;
const axes = ["x","y","z"];
const sameCell = (a,b) => !!a&&!!b&&a.x===b.x&&a.y===b.y&&a.z===b.z;
const cellCenter = cell => vec(cell.x,cell.y,cell.z+.5);
const cellNormalDirections = [vec(1,0,0),vec(-1,0,0),vec(0,1,0),vec(0,-1,0),vec(0,0,1),vec(0,0,-1)];
const boardMin = vec(-.5,-.5,0), boardMax = vec(BOARD_WIDTH-.5,BOARD_WIDTH-.5,BOARD_HEIGHT);
const moveMarkerSize = .34;
const digColor = color(255,185,72);
const captureColor = color(255,76,86);
const faceSamples = [[0,0],[-.3,-.3],[-.3,.3],[.3,-.3],[.3,.3]];
const capturePickMeshes = new Map();

function glbAccessor(gltf,binary,index){
  const accessor=gltf.accessors[index],view=gltf.bufferViews[accessor.bufferView],count=accessor.count;
  const start=(view.byteOffset??0)+(accessor.byteOffset??0),stride=view.byteStride??
    (accessor.type==="VEC3"?12:accessor.componentType===5121?1:accessor.componentType===5123?2:4);
  if(accessor.componentType===5126&&accessor.type==="VEC3"){
    const result=new Array(count),viewData=new DataView(binary.buffer,binary.byteOffset,binary.byteLength);
    for(let i=0;i<count;i++){const offset=start+i*stride;result[i]=vec(viewData.getFloat32(offset,true),viewData.getFloat32(offset+4,true),viewData.getFloat32(offset+8,true))}
    return result;
  }
  if(accessor.type==="SCALAR"&&[5121,5123,5125].includes(accessor.componentType)){
    const result=new Array(count),viewData=new DataView(binary.buffer,binary.byteOffset,binary.byteLength),size=accessor.componentType===5121?1:accessor.componentType===5123?2:4;
    for(let i=0;i<count;i++){const offset=start+i*stride;result[i]=size===1?viewData.getUint8(offset):size===2?viewData.getUint16(offset,true):viewData.getUint32(offset,true)}
    return result;
  }
  throw new Error("Piece GLB uses an unsupported accessor format.");
}

function transformGlbPoint(point,node){
  if(node.matrix){const m=node.matrix;return vec(m[0]*point.x+m[4]*point.y+m[8]*point.z+m[12],m[1]*point.x+m[5]*point.y+m[9]*point.z+m[13],m[2]*point.x+m[6]*point.y+m[10]*point.z+m[14])}
  const s=node.scale??[1,1,1],q=node.rotation??[0,0,0,1],t=node.translation??[0,0,0],p=vec(point.x*s[0],point.y*s[1],point.z*s[2]);
  const crossValue=vec(q[1]*p.z-q[2]*p.y,q[2]*p.x-q[0]*p.z,q[0]*p.y-q[1]*p.x),twice=mul(crossValue,2);
  const rotated=add(p,add(mul(twice,q[3]),vec(q[1]*twice.z-q[2]*twice.y,q[2]*twice.x-q[0]*twice.z,q[0]*twice.y-q[1]*twice.x)));
  return vec(rotated.x+t[0],rotated.y+t[1],rotated.z+t[2]);
}

function parsePieceGlb(buffer){
  const bytes=new Uint8Array(buffer),view=new DataView(buffer);
  if(view.getUint32(0,true)!==0x46546c67||view.getUint32(4,true)!==2)throw new Error("Piece asset is not a GLB 2.0 file.");
  const jsonLength=view.getUint32(12,true),jsonStart=20;
  const gltf=JSON.parse(new TextDecoder().decode(bytes.subarray(jsonStart,jsonStart+jsonLength)).replace(/\0.*$/s,""));
  const binaryHeader=jsonStart+jsonLength,binaryLength=view.getUint32(binaryHeader,true),binary=bytes.subarray(binaryHeader+8,binaryHeader+8+binaryLength);
  const triangles=[];
  let materialColor=[1,1,1];
  let minimumY=Infinity;
  const visit=(nodeIndex,chain)=>{
    const node=gltf.nodes[nodeIndex],next=[...chain,node];
    if(node.mesh!=null)for(const primitive of gltf.meshes[node.mesh].primitives){
      const positions=glbAccessor(gltf,binary,primitive.attributes.POSITION),indices=primitive.indices==null?positions.map((_,i)=>i):glbAccessor(gltf,binary,primitive.indices);
      if(primitive.material!=null){const factor=gltf.materials?.[primitive.material]?.pbrMetallicRoughness?.baseColorFactor;if(factor)materialColor=factor.slice(0,3)}
      if(indices.length%3)throw new Error("Piece GLB contains a non-triangle primitive.");
      for(let i=0;i<indices.length;i+=3){const points=[positions[indices[i]],positions[indices[i+1]],positions[indices[i+2]]].map(point=>{let transformed=point;for(let n=next.length-1;n>=0;n--)transformed=transformGlbPoint(transformed,next[n]);return transformed});minimumY=Math.min(minimumY,...points.map(point=>point.y));triangles.push(points)}
    }
    for(const child of node.children??[])visit(child,next);
  };
  const scene=gltf.scenes?.[gltf.scene??0];
  if(!scene)throw new Error("Piece GLB has no active scene.");
  for(const node of scene.nodes)visit(node,[]);
  if(!triangles.length)throw new Error("Piece GLB contains no triangle geometry.");
  return {triangles,materialColor,minimumY};
}

function rayBoxSpan(origin,direction,min,max) {
  let near=0,far=Infinity;
  for (const axis of axes) {
    const start=origin[axis],step=direction[axis];
    if (Math.abs(step)<1e-8) {
      if(start<min[axis]||start>max[axis])return null;
      continue;
    }
    const first=(min[axis]-start)/step,last=(max[axis]-start)/step;
    near=Math.max(near,Math.min(first,last));
    far=Math.min(far,Math.max(first,last));
    if(near>far)return null;
  }
  return {near,far};
}

const generalHalfSize = .31;
const generalBodySize = .61;
const generalPickHalfSize = .37;
const generalRails = [];
const generalMarkers = [];
for (const x of [-1, 0, 1]) {
  for (const y of [-1, 0, 1]) {
    for (const z of [-1, 0, 1]) {
      const axisCount = Math.abs(x) + Math.abs(y) + Math.abs(z);
      if (!axisCount) continue;
      const offset = mul(vec(x,y,z),generalHalfSize);
      if (axisCount === 1) {
        const faceOffset = mul(vec(x,y,z),generalHalfSize + .012);
        const size = vec(x ? .055 : .132, y ? .055 : .132, z ? .055 : .132);
        generalMarkers.push({offset:faceOffset,size,component:GeneralComponent.ORTHOGONAL});
      } else if (axisCount === 2) {
        const length = generalHalfSize * 2, width = .06;
        generalRails.push({offset,size:vec(x ? width : length, y ? width : length, z ? width : length)});
        const size = vec(x ? .085 : .132, y ? .085 : .132, z ? .085 : .132);
        generalMarkers.push({offset,size,component:GeneralComponent.PLANE_DIAGONAL});
      } else {
        generalMarkers.push({offset,size:vec(.108,.108,.108),component:GeneralComponent.SPACE_DIAGONAL});
      }
    }
  }
}

class MeshBuilder {
  constructor(){this.opaque=[];this.transparent=[]}
  tri(a,b,c,col,transparent=false){
    const triangle={points:[a,b,c],color:col,center:mul(add(add(a,b),c),1/3)};
    (transparent?this.transparent:this.opaque).push(triangle);
  }
  quad(a,b,c,d,col,transparent=false,doubleSided=false){
    this.tri(a,b,c,col,transparent);this.tri(a,c,d,col,transparent);
    if(doubleSided){this.tri(c,b,a,col,transparent);this.tri(d,c,a,col,transparent)}
  }
  cylinder(center,radius,height,segments,col,transparent=false){
    const top=center.z+height;
    for(let i=0;i<segments;i++){
      const a=i*TAU/segments,b=(i+1)*TAU/segments;
      const p0=add(center,vec(Math.cos(a)*radius,Math.sin(a)*radius,0));
      const p1=add(center,vec(Math.cos(b)*radius,Math.sin(b)*radius,0));
      const p2=vec(p1.x,p1.y,top),p3=vec(p0.x,p0.y,top),face=shade(col,.68+.25*Math.max(0,Math.sin(a)));
      this.quad(p0,p1,p2,p3,face,transparent);
      this.tri(vec(center.x,center.y,top),p3,p2,col,transparent);
      this.tri(center,p1,p0,shade(col,.55),transparent);
    }
  }
  cone(center,radius,height,segments,col,transparent=false,rotation=0){
    const transform=p=>add(center,rotation?rotateX(p,rotation):p),tip=transform(vec(0,0,height));
    for(let i=0;i<segments;i++){
      const a=i*TAU/segments,b=(i+1)*TAU/segments,p0=transform(vec(Math.cos(a)*radius,Math.sin(a)*radius,0)),p1=transform(vec(Math.cos(b)*radius,Math.sin(b)*radius,0));
      this.tri(p0,p1,tip,shade(col,.72+.24*Math.max(0,Math.sin(a))),transparent);
      this.tri(transform(vec(0,0,0)),p1,p0,shade(col,.55),transparent);
    }
  }
  sphere(center,radius,longitude,latitude,col,transparent=false){
    const point=(p,a)=>add(center,mul(vec(Math.cos(p)*Math.cos(a),Math.cos(p)*Math.sin(a),Math.sin(p)),radius));
    for(let lat=0;lat<latitude;lat++){
      const p0=-Math.PI/2+lat*Math.PI/latitude,p1=-Math.PI/2+(lat+1)*Math.PI/latitude;
      for(let lon=0;lon<longitude;lon++){
        const a0=lon*TAU/longitude,a1=(lon+1)*TAU/longitude;
        this.quad(point(p0,a0),point(p0,a1),point(p1,a1),point(p1,a0),shade(col,.82+.18*Math.sin(p1)),transparent);
      }
    }
  }
  box(center,size,col,transparent=false){
    const mn=sub(center,mul(size,.5)),mx=add(center,mul(size,.5));
    this.quad(vec(mn.x,mn.y,mx.z),vec(mx.x,mn.y,mx.z),vec(mx.x,mx.y,mx.z),vec(mn.x,mx.y,mx.z),col,transparent);
    this.quad(vec(mn.x,mx.y,mn.z),vec(mx.x,mx.y,mn.z),vec(mx.x,mn.y,mn.z),vec(mn.x,mn.y,mn.z),shade(col,.48),transparent);
    this.quad(vec(mx.x,mn.y,mn.z),vec(mx.x,mx.y,mn.z),vec(mx.x,mx.y,mx.z),vec(mx.x,mn.y,mx.z),shade(col,.72),transparent);
    this.quad(vec(mn.x,mx.y,mn.z),vec(mn.x,mn.y,mn.z),vec(mn.x,mn.y,mx.z),vec(mn.x,mx.y,mx.z),shade(col,.58),transparent);
    this.quad(vec(mn.x,mn.y,mn.z),vec(mx.x,mn.y,mn.z),vec(mx.x,mn.y,mx.z),vec(mn.x,mn.y,mx.z),shade(col,.57),transparent);
    this.quad(vec(mx.x,mx.y,mn.z),vec(mn.x,mx.y,mn.z),vec(mn.x,mx.y,mx.z),vec(mx.x,mx.y,mx.z),shade(col,.68),transparent);
  }
  planeBox(center,u,v,size,col){
    const hu=mul(u,size.x/2),hv=mul(v,size.y/2),hw=mul(norm(cross(u,v)),size.z/2),b00=sub(sub(sub(center,hu),hv),hw),b10=add(sub(sub(center,hv),hw),hu),b11=add(add(sub(center,hw),hu),hv),b01=add(sub(sub(center,hu),hw),hv),t00=add(b00,mul(hw,2)),t10=add(b10,mul(hw,2)),t11=add(b11,mul(hw,2)),t01=add(b01,mul(hw,2));
    this.quad(t00,t10,t11,t01,col);this.quad(b01,b11,b10,b00,shade(col,.48));this.quad(b10,b11,t11,t10,shade(col,.72));this.quad(b01,b00,t00,t01,shade(col,.58));this.quad(b00,b10,t10,t00,shade(col,.57));this.quad(b11,b01,t01,t11,shade(col,.68));
  }
  disc(center,radius,segments,col){for(let i=0;i<segments;i++){const a=i*TAU/segments,b=(i+1)*TAU/segments;this.tri(center,add(center,vec(Math.cos(a)*radius,Math.sin(a)*radius,0)),add(center,vec(Math.cos(b)*radius,Math.sin(b)*radius,0)),col,true)}}
  ring(center,radius,width,segments,col){for(let i=0;i<segments;i++){const a=i*TAU/segments,b=(i+1)*TAU/segments,p=(t,r)=>add(center,vec(Math.cos(t)*r,Math.sin(t)*r,0));this.quad(p(a,radius),p(b,radius),p(b,radius-width),p(a,radius-width),col,true)}}
  planeFrame(center,u,v,size,col,width,normal=cross(u,v)){
    const h=size/2,q=(a,b,c,d)=>dot(cross(sub(b,a),sub(c,a)),normal)>=0?this.quad(a,b,c,d,col,true):this.quad(d,c,b,a,col,true);
    q(sub(sub(center,mul(u,h)),mul(v,h)),add(sub(center,mul(v,h)),mul(u,h)),add(sub(center,mul(v,h-width)),mul(u,h)),sub(sub(center,mul(v,h-width)),mul(u,h)));
    q(add(sub(center,mul(u,h)),mul(v,h-width)),add(add(center,mul(u,h)),mul(v,h-width)),add(add(center,mul(u,h)),mul(v,h)),add(sub(center,mul(u,h)),mul(v,h)));
    q(sub(sub(center,mul(u,h)),mul(v,h)),sub(add(center,mul(v,h)),mul(u,h)),sub(add(center,mul(v,h)),mul(u,h-width)),sub(sub(center,mul(v,h)),mul(u,h-width)));
    q(sub(add(center,mul(u,h-width)),mul(v,h)),sub(add(center,mul(u,h)),mul(v,h)),add(add(center,mul(u,h)),mul(v,h)),add(add(center,mul(u,h-width)),mul(v,h)));
  }
}

function compile(gl,type,source){const s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(s));return s}
function program(gl){
  const vs=compile(gl,gl.VERTEX_SHADER,`#version 300 es
    in vec3 a_position; in vec4 a_color; out vec4 v_color;
    uniform vec3 u_camera; uniform vec3 u_right; uniform vec3 u_up; uniform vec3 u_forward;
    uniform vec2 u_perspective; uniform vec2 u_depth;
    void main(){vec3 d=a_position-u_camera;float depth=dot(d,u_forward);float z=((u_depth.y+u_depth.x)/(u_depth.y-u_depth.x))*depth-(2.0*u_depth.y*u_depth.x/(u_depth.y-u_depth.x));gl_Position=vec4(dot(d,u_right)/u_perspective.x,dot(d,u_up)/u_perspective.y,z,depth);v_color=a_color;}`);
  const fs=compile(gl,gl.FRAGMENT_SHADER,`#version 300 es
    precision mediump float; in vec4 v_color; out vec4 outColor; void main(){outColor=v_color;}`);
  const p=gl.createProgram();gl.attachShader(p,vs);gl.attachShader(p,fs);gl.linkProgram(p);if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(p));return p;
}

export class WorldRenderer {
  constructor(canvas){
    this.canvas=canvas;this.gl=canvas.getContext("webgl2",{alpha:false,antialias:true,premultipliedAlpha:false});
    if(!this.gl)throw new Error("WebGL 2 is required to render the 3D arena.");
    const gl=this.gl;this.program=program(gl);this.buffer=gl.createBuffer();
    this.locations={position:gl.getAttribLocation(this.program,"a_position"),color:gl.getAttribLocation(this.program,"a_color"),camera:gl.getUniformLocation(this.program,"u_camera"),right:gl.getUniformLocation(this.program,"u_right"),up:gl.getUniformLocation(this.program,"u_up"),forward:gl.getUniformLocation(this.program,"u_forward"),perspective:gl.getUniformLocation(this.program,"u_perspective"),depth:gl.getUniformLocation(this.program,"u_depth")};
    this.pieceModels=new Map();this.yaw=0;this.elevation=45;this.heightOffset=0;this.zoom=1;this.layerFocus=false;this.focusLayer=8;this.width=1;this.height=1;this.pixelRatio=1;this.updateCamera();
    gl.useProgram(this.program);gl.bindBuffer(gl.ARRAY_BUFFER,this.buffer);gl.enableVertexAttribArray(this.locations.position);gl.vertexAttribPointer(this.locations.position,3,gl.FLOAT,false,28,0);gl.enableVertexAttribArray(this.locations.color);gl.vertexAttribPointer(this.locations.color,4,gl.FLOAT,false,28,12);
    gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LEQUAL);gl.enable(gl.CULL_FACE);gl.cullFace(gl.BACK);gl.frontFace(gl.CCW);
  }
  async loadPieceModels(){
    const jobs=[];
    for(const side of ["white","black"])for(const kind of ["pawn","knight","bishop","rook","queen","king"]){
      jobs.push((async()=>{const url=new URL(`../../Content/Pieces/${side}/${kind}.glb`,import.meta.url),response=await fetch(url);if(!response.ok)throw new Error(`Could not load piece model: ${url.pathname}`);const sideName=side==="white"?Side.WHITE:Side.BLACK;this.pieceModels.set(`${sideName}:${Kind[kind.toUpperCase()]}`,parsePieceGlb(await response.arrayBuffer()))})());
    }
    await Promise.all(jobs);
  }
  resize(){
    const r=this.canvas.getBoundingClientRect();this.pixelRatio=Math.min(2,window.devicePixelRatio||1);this.width=Math.max(1,r.width);this.height=Math.max(1,r.height);
    const w=Math.round(this.width*this.pixelRatio),h=Math.round(this.height*this.pixelRatio);if(this.canvas.width!==w||this.canvas.height!==h){this.canvas.width=w;this.canvas.height=h}this.gl.viewport(0,0,w,h);this.updateCamera();
  }
  updateCamera(){
    this.target=vec(3.5,3.5,7.4+this.heightOffset);const distance=18.384777,elevation=Math.max(-90,Math.min(90,this.elevation))*Math.PI/180,horizontal=vec(Math.sin(this.yaw),-Math.cos(this.yaw),0),radial=add(mul(horizontal,Math.cos(elevation)),vec(0,0,Math.sin(elevation)));
    this.camera=add(this.target,mul(radial,distance));this.forward=mul(radial,-1);this.right=vec(Math.cos(this.yaw),Math.sin(this.yaw),0);this.up=norm(cross(this.right,this.forward));this.clueAway=mul(horizontal,-1);
    this.aspect=this.width/this.height;
    const portraitFit=Math.max(1,.8/this.aspect);
    this.tanHalfFov=8.8*portraitFit/(distance*Math.max(.55,Math.min(2.5,this.zoom)));
  }
  project(p){const d=sub(p,this.camera),depth=dot(d,this.forward),x=dot(d,this.right)/(depth*this.tanHalfFov*this.aspect),y=dot(d,this.up)/(depth*this.tanHalfFov);return{x:(x*.5+.5)*this.width,y:(.5-y*.5)*this.height,depth}}
  targetPoint(model,{target,plane,true3D}){
    const excavation=model.isExcavationTarget(target,plane);
    if(excavation)return this.visibleDigFace(target,model.solids)?.center??cellCenter(target);
    if(true3D||model.selected?.kind===Kind.GENERAL)return cellCenter(target);
    return this.moveGeometry(plane,target).center;
  }
  visibleDigFace(target,solids){
    if(!this.renderedSolid(solids,target.x,target.y,target.z))return null;
    const towardCamera=sub(this.camera,cellCenter(target));
    const faces=this.cellFaces(target,solids).filter(face=>dot(face.normal,towardCamera)>.5)
      .sort((a,b)=>dot(b.normal,towardCamera)-dot(a.normal,towardCamera));
    for(const face of faces){
      for(const [u,v] of faceSamples){
        const point=add(face.center,add(mul(face.u,u),mul(face.v,v)));
        const ray=norm(sub(point,this.camera));
        if(sameCell(this.traceTerrain(ray,solids)?.cell,target))return {...face,center:add(point,mul(face.normal,.015))};
      }
    }
    return null;
  }
  get focusStart(){return Math.max(0,Math.min(BOARD_HEIGHT-2,this.focusLayer))}
  renderedSolid(solids,x,y,z){return this.solid(solids,x,y,z)&&(!this.layerFocus||z>=this.focusStart&&z<=this.focusStart+1)}
  cellFaceGeometry(cell,normal){let u,v;if(normal.x){u=vec(0,normal.x>0?1:-1,0);v=vec(0,0,1)}else if(normal.y){u=vec(normal.y>0?-1:1,0,0);v=vec(0,0,1)}else{u=vec(1,0,0);v=vec(0,normal.z>0?1:-1,0)}return{center:add(cellCenter(cell),mul(normal,.5)),u,v,normal}}
  cellFaces(cell,solids){return cellNormalDirections.filter(n=>!this.renderedSolid(solids,cell.x+n.x,cell.y+n.y,cell.z+n.z)).map(n=>this.cellFaceGeometry(cell,n))}
  rayDirection(point){const x=point.x/this.width*2-1,y=1-point.y/this.height*2;return norm(add(this.forward,add(mul(this.right,x*this.tanHalfFov*this.aspect),mul(this.up,y*this.tanHalfFov))))}
  pickCell(point,solids,pieces){
    const occupied=new Set(pieces.map(({position:p})=>solidIndex(p.x,p.y,p.z)));
    return this.traceTerrain(this.rayDirection(point),solids,occupied);
  }
  traceTerrain(direction,solids,occupied=null){
    const span=rayBoxSpan(this.camera,direction,boardMin,boardMax);
    if(!span)return null;
    const start=add(this.camera,mul(direction,span.near+1e-7));
    const cell=vec(Math.floor(start.x+.5),Math.floor(start.y+.5),Math.floor(start.z));
    const step=vec(Math.sign(direction.x),Math.sign(direction.y),Math.sign(direction.z));
    const next=vec(step.x?(cell.x+step.x*.5-this.camera.x)/direction.x:Infinity,
      step.y?(cell.y+step.y*.5-this.camera.y)/direction.y:Infinity,
      step.z?(cell.z+(step.z>0?1:0)-this.camera.z)/direction.z:Infinity);
    const stride=vec(1/Math.abs(direction.x),1/Math.abs(direction.y),1/Math.abs(direction.z));
    let distance=span.near;
    while(insideBoard(cell.x,cell.y,cell.z)&&distance<=span.far){
      if(this.renderedSolid(solids,cell.x,cell.y,cell.z)&&!occupied?.has(solidIndex(cell.x,cell.y,cell.z)))return {cell,distance};
      distance=Math.min(next.x,next.y,next.z);
      // On a shared edge or corner the ray enters the diagonally adjacent cell.
      for(const axis of axes){
        if(next[axis]>distance+1e-8)continue;
        cell[axis]+=step[axis];
        next[axis]+=stride[axis];
      }
    }
    return null;
  }
  boxDistance(direction,center,halfSize){
    const half=vec(halfSize,halfSize,halfSize);
    return rayBoxSpan(this.camera,direction,sub(center,half),add(center,half))?.near??Infinity;
  }
  pickSpecialMove(point,model,moves,split=false){
    const direction=this.rayDirection(point),digMoves=[],captures=new Map();
    let hiddenMove=null,hiddenDistance=Infinity;
    for(const move of moves){
      const {target,plane}=move;
      if(model.isExcavationTarget(target,plane)){
        digMoves.push(move);
        const distance=this.boxDistance(direction,cellCenter(target),moveMarkerSize/2);
        if(distance<hiddenDistance&&!this.visibleDigFace(target,model.solids)){
          hiddenMove={move,cell:target,hidden:true};
          hiddenDistance=distance;
        }
      } else {
        const piece=model.capturablePiece(move,split);
        if(piece)captures.set(piece.id,move);
      }
    }
    if(!digMoves.length&&!captures.size)return null;

    const terrain=this.traceTerrain(direction,model.solids);
    if(hiddenMove&&!sameCell(hiddenMove.cell,terrain?.cell))return hiddenMove;
    const piece=this.pickPieceAlongRay(direction,model.pieces,true);
    if(piece&&(!terrain||piece.distance<terrain.distance)){
      const move=captures.get(piece.piece.id);
      return move?{move,pieceId:piece.piece.id}:hiddenMove;
    }
    const move=terrain&&digMoves.find(candidate=>sameCell(candidate.target,terrain.cell));
    return move?{move,cell:terrain.cell,hidden:false}:null;
  }
  captureSurfaceDistance(direction,piece){
    const key=piece.kind===Kind.GENERAL?`${piece.side}:${piece.kind}:${piece.generalComponents}`:`${piece.side}:${piece.kind}`;
    let geometry=capturePickMeshes.get(key);
    if(!geometry){
      const mesh=new MeshBuilder(),min=vec(Infinity,Infinity,Infinity),max=vec(-Infinity,-Infinity,-Infinity);
      this.buildPiece(mesh,{piece,position:vec(),opacity:1},false);
      const triangles=mesh.opaque.map(({points:[a,b,c]})=>{
        for(const point of [a,b,c])for(const axis of axes){
          min[axis]=Math.min(min[axis],point[axis]);
          max[axis]=Math.max(max[axis],point[axis]);
        }
        return {a,ab:sub(b,a),ac:sub(c,a)};
      });
      geometry={triangles,min,max};
      capturePickMeshes.set(key,geometry);
    }
    const origin=sub(this.camera,piece.position);
    if(!rayBoxSpan(origin,direction,geometry.min,geometry.max))return Infinity;
    let best=Infinity;
    for(const {a,ab,ac} of geometry.triangles){
      const perpendicular=cross(direction,ac),det=dot(ab,perpendicular);
      if(det<=1e-8)continue;
      const offset=sub(origin,a),u=dot(offset,perpendicular)/det;
      if(u<0||u>1)continue;
      const crossOffset=cross(offset,ab),v=dot(direction,crossOffset)/det;
      if(v<0||u+v>1)continue;
      const distance=dot(ac,crossOffset)/det;
      if(distance>0)best=Math.min(best,distance);
    }
    return best;
  }
  cylinderDistance(direction,at,radius,height){
    const ox=this.camera.x-at.x,oy=this.camera.y-at.y,a=direction.x*direction.x+direction.y*direction.y;
    let best=Infinity;
    if(a>1e-6){
      const b=2*(ox*direction.x+oy*direction.y),c=ox*ox+oy*oy-radius*radius,discriminant=b*b-4*a*c;
      if(discriminant>=0){
        const root=Math.sqrt(discriminant);
        for(const distance of [(-b-root)/(2*a),(-b+root)/(2*a)]){
          const z=this.camera.z+direction.z*distance;
          if(distance>0&&z>=at.z&&z<=at.z+height)best=Math.min(best,distance);
        }
      }
    }
    if(Math.abs(direction.z)>1e-6)for(const z of [at.z,at.z+height]){
      const distance=(z-this.camera.z)/direction.z,x=ox+direction.x*distance,y=oy+direction.y*distance;
      if(distance>0&&x*x+y*y<=radius*radius)best=Math.min(best,distance);
    }
    return best;
  }
  pickPiece(point,pieces){return this.pickPieceAlongRay(this.rayDirection(point),pieces)}
  pickPieceAlongRay(direction,pieces,exact=false){let best=null,bestDistance=Infinity;for(const piece of pieces){const distance=exact?this.captureSurfaceDistance(direction,piece):piece.kind===Kind.GENERAL?this.boxDistance(direction,cellCenter(piece.position),generalPickHalfSize):this.cylinderDistance(direction,piece.position,.22,.9);if(distance<bestDistance){best=piece;bestDistance=distance}}return best?{piece:best,distance:bestDistance}:null}
  moveGeometry(plane,target){
    if(plane===Plane.XZ){const n=this.camera.y>=target.y?vec(0,1,0):vec(0,-1,0);return{center:add(cellCenter(target),mul(n,.012)),u:vec(1,0,0),v:vec(0,0,1),normal:n}}
    if(plane===Plane.YZ){const n=this.camera.x>=target.x?vec(1,0,0):vec(-1,0,0);return{center:add(cellCenter(target),mul(n,.012)),u:vec(0,1,0),v:vec(0,0,1),normal:n}}
    const above=this.camera.z>=target.z+.5,normal=vec(0,0,above?1:-1),z=target.z+(above?.025:-.025);return{center:vec(target.x,target.y,z),u:vec(1,0,0),v:vec(0,above?1:-1,0),normal};
  }
  solid(solids,x,y,z){return insideBoard(x,y,z)&&solids[solidIndex(x,y,z)]===1}
  terrainColor(x,y,z,factor,highlighted){const c=highlighted?digColor:(x+y+z)%2===0?color(237,214,176):color(184,135,98);return shade(c,factor)}
  cellFace(mesh,x,y,z,face,col,transparent=false){
    const mn=vec(x-.5,y-.5,z),mx=vec(x+.5,y+.5,z+1),q=(a,b,c,d)=>mesh.quad(a,b,c,d,col,transparent);
    if(face==="top")q(vec(mn.x,mn.y,mx.z),vec(mx.x,mn.y,mx.z),vec(mx.x,mx.y,mx.z),vec(mn.x,mx.y,mx.z));
    else if(face==="bottom")q(vec(mn.x,mx.y,mn.z),vec(mx.x,mx.y,mn.z),vec(mx.x,mn.y,mn.z),vec(mn.x,mn.y,mn.z));
    else if(face==="east")q(vec(mx.x,mn.y,mn.z),vec(mx.x,mx.y,mn.z),vec(mx.x,mx.y,mx.z),vec(mx.x,mn.y,mx.z));
    else if(face==="west")q(vec(mn.x,mx.y,mn.z),vec(mn.x,mn.y,mn.z),vec(mn.x,mn.y,mx.z),vec(mn.x,mx.y,mx.z));
    else if(face==="north")q(vec(mn.x,mn.y,mn.z),vec(mx.x,mn.y,mn.z),vec(mx.x,mn.y,mx.z),vec(mn.x,mn.y,mx.z));
    else q(vec(mx.x,mx.y,mn.z),vec(mn.x,mx.y,mn.z),vec(mn.x,mx.y,mx.z),vec(mx.x,mx.y,mx.z));
  }
  buildTerrain(mesh,solids,hoveredCell=null){
    const focusStart=this.focusStart,inFocus=z=>z>=focusStart&&z<=focusStart+1;
    for(let x=0;x<BOARD_WIDTH;x++)for(let y=0;y<BOARD_WIDTH;y++)for(let z=0;z<BOARD_HEIGHT;z++){
      if(!this.solid(solids,x,y,z)||this.layerFocus&&!inFocus(z))continue;
      const hovered=hoveredCell?.x===x&&hoveredCell.y===y&&hoveredCell.z===z;
      if(this.layerFocus){const top=this.terrainColor(x,y,z,1.18,hovered),side=this.terrainColor(x,y,z,.78,hovered);if(!this.renderedSolid(solids,x,y,z+1))this.cellFace(mesh,x,y,z,"top",top);if(!this.renderedSolid(solids,x,y,z-1))this.cellFace(mesh,x,y,z,"bottom",side);if(!this.renderedSolid(solids,x+1,y,z))this.cellFace(mesh,x,y,z,"east",side);if(!this.renderedSolid(solids,x-1,y,z))this.cellFace(mesh,x,y,z,"west",side);if(!this.renderedSolid(solids,x,y-1,z))this.cellFace(mesh,x,y,z,"north",side);if(!this.renderedSolid(solids,x,y+1,z))this.cellFace(mesh,x,y,z,"south",side);continue}
      const top=this.terrainColor(x,y,z,1,hovered),a=this.terrainColor(x,y,z,.68,hovered),b=this.terrainColor(x,y,z,.51,hovered);
      if(!this.solid(solids,x,y,z+1))this.cellFace(mesh,x,y,z,"top",top);if(!this.solid(solids,x,y,z-1))this.cellFace(mesh,x,y,z,"bottom",b);if(!this.solid(solids,x+1,y,z))this.cellFace(mesh,x,y,z,"east",a);if(!this.solid(solids,x-1,y,z))this.cellFace(mesh,x,y,z,"west",b);if(!this.solid(solids,x,y+1,z))this.cellFace(mesh,x,y,z,"south",a);if(!this.solid(solids,x,y-1,z))this.cellFace(mesh,x,y,z,"north",b);
    }
    if(this.layerFocus)for(let layer=focusStart;layer<=focusStart+1;layer++){const z=layer+.012,c=vec(3.5,3.5,z);mesh.quad(vec(-.55,-.55,z),vec(7.55,-.55,z),vec(7.55,7.55,z),vec(-.55,7.55,z),color(65,235,213,22),true);mesh.planeFrame(c,vec(1,0,0),vec(0,1,0),8.18,color(93,255,229,155),.035,vec(0,0,1))}
  }
  buildHints(mesh,overlay,model,moves,hoveredMove){
    const hiddenDigs=[];
    for(const move of moves){
      const {target,plane,true3D}=move,out=model.previewMove(move),excavation=out===Outcome.EXCAVATION;
      if(hoveredMove?.pieceId===model.pieceAt(target)?.id&&hoveredMove?.pieceId!=null)continue;
      const col=out===Outcome.FATAL?alpha(captureColor,215/255):(excavation||out===Outcome.CRATER)?alpha(digColor,210/255):color(72,245,209,190);
      if(!excavation&&(true3D||model.selected?.kind===Kind.GENERAL)){
        mesh.box(cellCenter(target),vec(moveMarkerSize,moveMarkerSize,moveMarkerSize),col,true);
        continue;
      }
      if(excavation&&sameCell(hoveredMove?.cell,target)&&!hoveredMove.hidden)continue;
      const g=excavation?this.visibleDigFace(target,model.solids):this.moveGeometry(plane,target);
      if(!g){hiddenDigs.push(cellCenter(target));continue;}
      const h=moveMarkerSize/2;
      const a=sub(sub(g.center,mul(g.u,h)),mul(g.v,h)),b=add(sub(g.center,mul(g.v,h)),mul(g.u,h)),c=add(add(g.center,mul(g.u,h)),mul(g.v,h)),d=add(sub(g.center,mul(g.u,h)),mul(g.v,h));
      if(dot(cross(sub(b,a),sub(c,a)),g.normal)>=0)mesh.quad(a,b,c,d,col,true);else mesh.quad(d,c,b,a,col,true);mesh.planeFrame(add(g.center,mul(g.normal,.006)),g.u,g.v,moveMarkerSize,shade(col,1.3),.014,g.normal);
    }
    hiddenDigs.sort((a,b)=>dot(sub(b,a),this.forward));
    for(const center of hiddenDigs){
      const hovered=hoveredMove?.hidden&&sameCell(hoveredMove.cell,vec(center.x,center.y,center.z-.5));
      overlay.box(center,vec(moveMarkerSize,moveMarkerSize,moveMarkerSize),hovered?shade(digColor,1.18):digColor);
    }
  }
  buildCellMarks(mesh,model,solids,showBotMarks=true){const focusStart=this.focusStart,visible=z=>!this.layerFocus||z>=focusStart&&z<=focusStart+1,parse=encoded=>{const[x,y,z]=encoded.split(",").map(Number);return{x,y,z}};for(const encoded of model.safeMarks??[]){const cell=parse(encoded);if(!this.solid(solids,cell.x,cell.y,cell.z)||!visible(cell.z))continue;for(const g of this.cellFaces(cell,solids))mesh.planeFrame(add(g.center,mul(g.normal,.018)),g.u,g.v,.56,color(73,235,207,235),.055,g.normal)}for(const encoded of model.mineFlags??[]){const cell=parse(encoded);if(!this.solid(solids,cell.x,cell.y,cell.z)||!visible(cell.z))continue;for(const g of this.cellFaces(cell,solids)){const a=norm(add(g.u,g.v)),b=norm(sub(g.u,g.v)),center=add(g.center,mul(g.normal,.035)),red=color(247,73,97);mesh.planeBox(center,a,b,vec(.58,.075,.055),red);mesh.planeBox(center,b,a,vec(.58,.075,.055),red)}}if(!showBotMarks)return;for(const encoded of model.botSafeMarks??[]){const cell=parse(encoded);if(!this.solid(solids,cell.x,cell.y,cell.z)||!visible(cell.z))continue;for(const g of this.cellFaces(cell,solids))mesh.planeFrame(add(g.center,mul(g.normal,.022)),g.u,g.v,.43,color(86,169,255,235),.045,g.normal)}for(const encoded of model.botMineFlags??[]){const cell=parse(encoded);if(!this.solid(solids,cell.x,cell.y,cell.z)||!visible(cell.z))continue;for(const g of this.cellFaces(cell,solids)){const a=norm(add(g.u,g.v)),b=norm(sub(g.u,g.v)),center=add(g.center,mul(g.normal,.041)),orange=color(255,166,72);mesh.planeBox(center,a,b,vec(.43,.06,.05),orange);mesh.planeBox(center,b,a,vec(.43,.06,.05),orange)}}}
  buildClues(mesh,solids,mines,revealedClues){
    const glyphs={0:"abcdef",1:"bc",2:"abdeg",3:"abcdg",4:"bcfg",5:"acdfg",6:"acdefg",7:"abc",8:"abcdefg",9:"abcdfg"};
    const segments={a:[0,.25,1],b:[.16,.13,0],c:[.16,-.13,0],d:[0,-.25,1],e:[-.16,-.13,0],f:[-.16,.13,0],g:[0,0,1]};
    const mineAt=(x,y,z)=>insideBoard(x,y,z)&&!!mines[solidIndex(x,y,z)],clueAt=(x,y,z)=>{if(x< -1||x>BOARD_WIDTH||y< -1||y>BOARD_WIDTH||z< -1||z>BOARD_HEIGHT||mineAt(x,y,z))return null;let count=0;for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++)for(let dz=-1;dz<=1;dz++)if(mineAt(x+dx,y+dy,z+dz))count++;return count};
    const focusStart=this.focusStart;
    for(const encoded of revealedClues??[]){const[x,y,z]=encoded.split(",").map(Number),clue=clueAt(x,y,z);if(clue==null||(!this.layerFocus&&clue===0)||(this.layerFocus&&(z<focusStart||z>focusStart+1))||this.solid(solids,x,y,z))continue;
      const digits=String(clue),scale=digits.length>1?.68:1,col=clue>=4?color(255,102,122):clue>=2?color(255,209,102):clue===0?color(54,115,119):color(127,255,240),right=this.right,up=this.up;
      for(let index=0;index<digits.length;index++){const offset=(index-(digits.length-1)/2)*.38*scale;for(const id of glyphs[digits[index]]??[]){const[sx,sy,horizontal]=segments[id],center=add(vec(x,y,z+.49),add(mul(right,offset+sx*scale),mul(up,sy*scale))),size=horizontal?vec(.30*scale,.065*scale,.07):vec(.065*scale,.23*scale,.07);mesh.planeBox(center,right,up,size,col)}}
    }
  }
  buildPiece(mesh,rendered,selected,captureHovered=false){
    const p=rendered.piece,o=rendered.opacity,transparent=o<.98,at=rendered.position;
    const body=alpha(captureHovered?captureColor:p.side===Side.WHITE?color(235,225,199):color(35,41,55),o);
    const trim=alpha(captureHovered?shade(captureColor,1.18):p.side===Side.WHITE?color(73,218,200):color(231,83,109),o);
    const dark=alpha(captureHovered?shade(captureColor,.76):p.side===Side.WHITE?color(154,158,146):color(12,16,24),o);
    if(selected){mesh.disc(add(at,vec(0,0,.015)),.48,24,alpha(color(78,255,224,115),o));mesh.ring(add(at,vec(0,0,.021)),.49,.035,28,alpha(color(119,255,233),o))}
    if (p.kind === Kind.GENERAL) {
      const center=add(at,vec(0,0,.5));
      const core=captureHovered||p.side===Side.WHITE?body:alpha(color(60,70,87),o);
      const rail=captureHovered?dark:alpha(p.side===Side.WHITE?color(74,133,138):color(146,78,96),o);
      const marker=p.promoted&&!captureHovered?alpha(color(255,204,104),o):trim;
      mesh.box(center,vec(generalBodySize,generalBodySize,generalBodySize),core,transparent);
      for (const {offset,size} of generalRails) mesh.box(add(center,offset),size,rail,transparent);
      for (const {offset,size,component} of generalMarkers) {
        if (p.generalComponents & component) mesh.box(add(center,offset),size,marker,transparent);
      }
      return;
    }
    const model=this.pieceModels.get(`${p.side}:${p.kind}`);
    if(model){this.buildImportedPiece(mesh,rendered,model,transparent,captureHovered);return}
    mesh.cylinder(at,.34,.11,20,trim,transparent);mesh.cylinder(add(at,vec(0,0,.09)),.28,.10,20,body,transparent);mesh.cone(add(at,vec(0,0,.18)),.22,.42,20,dark,transparent);const crown=add(at,vec(0,0,.57));
    if(p.kind===Kind.PAWN)mesh.sphere(crown,.16,10,8,body,transparent);
    else if(p.kind===Kind.ROOK){mesh.cylinder(add(crown,vec(0,0,-.03)),.22,.26,12,body,transparent);for(let i=0;i<4;i++){const a=i*Math.PI/2;mesh.box(add(crown,vec(Math.cos(a)*.15,Math.sin(a)*.15,.17)),vec(.14,.14,.16),trim,transparent)}}
    else if(p.kind===Kind.KNIGHT){mesh.sphere(add(crown,vec(0,0,.02)),.19,9,7,body,transparent);mesh.cone(add(crown,vec(0,-.04,.05)),.18,.42,12,body,transparent,-.72);mesh.sphere(add(crown,vec(0,-.24,.31)),.12,9,7,body,transparent)}
    else if(p.kind===Kind.BISHOP){mesh.sphere(crown,.19,12,8,body,transparent);mesh.cone(add(crown,vec(0,0,.16)),.12,.30,12,trim,transparent)}
    else if(p.kind===Kind.TRISHOP){mesh.sphere(crown,.18,12,8,body,transparent);for(let i=0;i<3;i++){const a=i*TAU/3;mesh.cone(add(crown,vec(Math.cos(a)*.12,Math.sin(a)*.12,.10)),.08,.30,8,trim,transparent)}}
    else if(p.kind===Kind.QUEEN){mesh.cone(add(crown,vec(0,0,-.02)),.25,.28,16,body,transparent);for(let i=0;i<5;i++){const a=i*TAU/5;mesh.sphere(add(crown,vec(Math.cos(a)*.20,Math.sin(a)*.20,.27)),.065,7,5,trim,transparent)}}
    else if(p.kind===Kind.KING){mesh.sphere(crown,.18,12,8,body,transparent);mesh.box(add(crown,vec(0,0,.28)),vec(.07,.07,.33),trim,transparent);mesh.box(add(crown,vec(0,0,.34)),vec(.28,.07,.07),trim,transparent)}
  }
  buildImportedPiece(mesh,rendered,model,transparent,captured){
    const p=rendered.piece,anchor=rendered.position,lightDirection=norm(vec(-.35,-.55,.95));
    const materialStrength=captured?1:.70+.30*(model.materialColor[0]+model.materialColor[1]+model.materialColor[2])/3;
    const base=captured?captureColor:p.side===Side.WHITE?color(235,225,199):color(70,77,96);
    const toArena=point=>p.side===Side.WHITE?vec(anchor.x+point.x,anchor.y-point.z,anchor.z+point.y-model.minimumY):vec(anchor.x-point.x,anchor.y+point.z,anchor.z+point.y-model.minimumY);
    for(const [modelA,modelB,modelC] of model.triangles){
      const a=toArena(modelA),b=toArena(modelB),c=toArena(modelC),normal=norm(cross(sub(b,a),sub(c,a)));
      const light=.58+.42*Math.max(0,dot(normal,lightDirection));
      mesh.tri(a,b,c,alpha(shade(base,materialStrength*light),rendered.opacity),transparent);
    }
  }
  vertices(triangles){const data=new Float32Array(triangles.length*21);let i=0;for(const t of triangles)for(const p of t.points){data[i++]=p.x;data[i++]=p.y;data[i++]=p.z;data[i++]=t.color[0];data[i++]=t.color[1];data[i++]=t.color[2];data[i++]=t.color[3]}return data}
  drawTriangles(triangles,transparent=false){if(!triangles.length)return;const gl=this.gl,data=this.vertices(triangles);gl.bindBuffer(gl.ARRAY_BUFFER,this.buffer);gl.bufferData(gl.ARRAY_BUFFER,data,gl.DYNAMIC_DRAW);if(transparent){gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);gl.depthMask(false)}else{gl.disable(gl.BLEND);gl.depthMask(true)}gl.drawArrays(gl.TRIANGLES,0,data.length/7);if(transparent){gl.depthMask(true);gl.disable(gl.BLEND)}}
  render(model,solids,pieces,moves,mines=model.mines,revealedClues=model.revealedClues,showBotMarks=true,hoveredMove=null){
    this.resize();const mesh=new MeshBuilder(),overlay=new MeshBuilder();
    this.buildTerrain(mesh,solids,hoveredMove?.hidden?null:hoveredMove?.cell);this.buildCellMarks(mesh,model,solids,showBotMarks);this.buildClues(mesh,solids,mines,revealedClues);this.buildHints(mesh,overlay,model,moves,hoveredMove);
    for(const p of [...pieces].sort((a,b)=>dot(sub(b.position,this.camera),sub(b.position,this.camera))-dot(sub(a.position,this.camera),sub(a.position,this.camera))))this.buildPiece(mesh,p,p.piece.id===model.selectedId,p.piece.id===hoveredMove?.pieceId);
    mesh.transparent.sort((a,b)=>dot(sub(b.center,this.camera),sub(b.center,this.camera))-dot(sub(a.center,this.camera),sub(a.center,this.camera)));
    const gl=this.gl,l=this.locations;gl.clearColor(7/255,11/255,20/255,1);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);gl.useProgram(this.program);gl.uniform3f(l.camera,this.camera.x,this.camera.y,this.camera.z);gl.uniform3f(l.right,this.right.x,this.right.y,this.right.z);gl.uniform3f(l.up,this.up.x,this.up.y,this.up.z);gl.uniform3f(l.forward,this.forward.x,this.forward.y,this.forward.z);gl.uniform2f(l.perspective,this.tanHalfFov*this.aspect,this.tanHalfFov);gl.uniform2f(l.depth,.1,80);this.drawTriangles(mesh.opaque);this.drawTriangles(mesh.transparent,true);
    if(overlay.opaque.length){gl.disable(gl.DEPTH_TEST);this.drawTriangles(overlay.opaque);gl.enable(gl.DEPTH_TEST);}
  }
}
