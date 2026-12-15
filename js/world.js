import * as THREE from 'three';
import { NOISE, RING, LOGV_PARS, LOGV, LOGF_PARS, LOGF } from './shaders.js';
import { pbr, swapEnv, loadGLTF, bakeGeometry } from './materials.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const loadModel = (name, cb) => loadGLTF(name).then(cb).catch(e => console.warn(name, e));
// fit a loaded model: centre it, scale to a target length on its longest axis
function prepModel(root, envMap, envI = 0.35) {
  root.traverse(o => {
    if (!o.isMesh) return;
    o.castShadow = false; o.receiveShadow = false;
    const ms = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of ms) { m.envMap = envMap; m.envMapIntensity = envI; if (m.map) m.map.anisotropy = 8; }
  });
  return root;
}

// ------------------------------------------------------------- layout (world units ≈ metres)
export const PLANET_R = 6000;
export const SUN_DIR = new THREE.Vector3(0.9, 0.3, -0.2).normalize(); // direction toward the sun
export const POS = {
  station: new THREE.Vector3(9000, 3800, 17500),
  dock: null, // filled below
  seamAbove: new THREE.Vector3(3390, 1300, 12654),
  seamBelow: new THREE.Vector3(3390, -1600, 12654),
  seamCenter: new THREE.Vector3(3390, 0, 12654),
  ys: new THREE.Vector3(-8200, -3200, 41000),
};
export const YS_R = 760;
POS.buoy = POS.ys.clone().add(new THREE.Vector3(-510, -450, -2910));   // near the terminator, facing the approach
POS.ysFar = POS.ys.clone().add(new THREE.Vector3(-2790, -930, 630));    // deep on the night side
const tmpV = new THREE.Vector3(), tmpQ = new THREE.Quaternion();

function logShader(o) { return new THREE.ShaderMaterial(o); }

export class World {
  constructor(scene, renderer) {
    this.scene = scene;
    this.root = new THREE.Group(); this.root.name = 'worldRoot';
    this.root.matrixAutoUpdate = true;
    scene.add(this.root);
    this.sky = new THREE.Group(); scene.add(this.sky);
    this.time = 0;
    this.sunUniform = { value: SUN_DIR.clone() };
    const loader = new THREE.TextureLoader();
    const aniso = renderer ? renderer.capabilities.getMaxAnisotropy() : 8;
    this.tex = (url, srgb = true, wrap = THREE.RepeatWrapping) => {
      const t = loader.load(url);
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.anisotropy = aniso; t.wrapS = wrap; t.wrapT = THREE.ClampToEdgeWrapping;
      return t;
    };
    const pm = new THREE.PMREMGenerator(renderer);
    this.hwEnv = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    this.ringTex = this.tex('assets/tex/8k_saturn_ring_alpha.png', true, THREE.ClampToEdgeWrapping);
    this.iceTex = this.tex('assets/tex/europa_8k.jpg');
    this._buildSky();
    this._buildPlanet();
    this._buildYs();
    this._buildStation();
    this._buildDebris();
    this._buildStructure();
    this._buildBuoy();
    this._buildDust();
    swapEnv(renderer, 'studio_small_09_1k', this.hwEnv, [this.root], env => { this.hwEnv = env; });
    // sunlight (direction updated every frame in ship space)
    this.sun = new THREE.DirectionalLight(0xfff1de, 2.7);
    // cinematic fill for exterior shots (driven by the game)
    this.fill = new THREE.DirectionalLight(0x9db4d0, 0); scene.add(this.fill); scene.add(this.fill.target);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const c = this.sun.shadow.camera; c.left = -22; c.right = 22; c.top = 22; c.bottom = -22; c.near = 1; c.far = 120;
    this.sun.shadow.bias = -0.0004; this.sun.shadow.normalBias = 0.03;
    scene.add(this.sun); scene.add(this.sun.target);
    this.planetshine = new THREE.HemisphereLight(0x6a7c90, 0x1b130d, 0.12);
    scene.add(this.planetshine);
  }

  // ------------------------------------------------------------- sky
  _buildSky() {
    const geo = new THREE.SphereGeometry(900000, 96, 48);
    // background: NASA/Goddard SVS Deep Star Maps 2020 "milkyway" (the sky with the Hipparcos/Tycho stars
    // taken out: Milky Way light, dust lanes and the faint Gaia star field), stored as sRGB(linear * MW_K)
    const MW_K = 6.0;
    const mwTex = this.tex('assets/tex/milkyway_8k.jpg');
    mwTex.generateMipmaps = true; mwTex.minFilter = THREE.LinearMipmapLinearFilter; mwTex.anisotropy = 4;
    // orient the galaxy: map-frame galactic pole/centre -> where we want them in game space
    const nMap = new THREE.Vector3(0.8647, -0.4472, -0.2286).normalize();
    const gcMap = new THREE.Vector3(-0.173, -0.38, 0.904);
    const nGame = new THREE.Vector3(0.331, 0.857, -0.394).normalize();
    const gcGame = new THREE.Vector3(-0.30, -0.10, -1.0);
    const basis = (n, c) => { c = c.clone().sub(n.clone().multiplyScalar(c.dot(n))).normalize(); const b = new THREE.Vector3().crossVectors(n, c); return new THREE.Matrix3().set(n.x, c.x, b.x, n.y, c.y, b.y, n.z, c.z, b.z); };
    const Bm = basis(nMap, gcMap), Bg = basis(nGame, gcGame);
    const skyRot = Bm.clone().multiply(Bg.clone().transpose()); // game dir -> map dir
    this.skyRot = skyRot;
    const mat = new THREE.ShaderMaterial({
      uniforms: { uSun: this.sunUniform, uTime: { value: 0 }, uFade: { value: 1 }, uStars: { value: mwTex }, uRot: { value: skyRot }, uExp: { value: 1.0 / MW_K } },
      vertexShader: `varying vec3 vDir; void main(){ vDir=normalize(position); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
      fragmentShader: `
        uniform vec3 uSun; uniform float uTime; uniform float uFade; uniform sampler2D uStars; uniform mat3 uRot; uniform float uExp; varying vec3 vDir;
        void main(){
          vec3 d=normalize(vDir);
          vec3 m=normalize(uRot*d);
          vec2 uv=vec2(atan(m.z,m.x)*0.15915494+0.5, asin(clamp(m.y,-1.0,1.0))*0.31830989+0.5);
          // seam-free lod: use the derivative of a continuous longitude
          vec2 uv2=vec2(atan(-m.z,-m.x)*0.15915494, uv.y);
          vec2 dx=dFdx(uv), dx2=dFdx(uv2), dy=dFdy(uv), dy2=dFdy(uv2);
          if(abs(dx2.x)<abs(dx.x)) dx.x=dx2.x; if(abs(dy2.x)<abs(dy.x)) dy.x=dy2.x;
          vec3 col=textureGrad(uStars,uv,dx,dy).rgb*uExp;
          // the sun
          float sd=max(0.0,dot(d,uSun));
          float ang=acos(min(1.0,sd));
          float disc=smoothstep(0.0062,0.0052,ang);
          col+=vec3(1.0,0.93,0.82)*disc*40.0;
          col+=vec3(1.0,0.8,0.6)*exp(-ang*55.0)*1.6;
          col+=vec3(1.0,0.7,0.45)*exp(-ang*9.0)*0.12;
          gl_FragColor=vec4(col*uFade,1.0);
        }`,
      side: THREE.BackSide, depthWrite: false, depthTest: false,
    });
    const sky = new THREE.Mesh(geo, mat);
    sky.renderOrder = -1000; sky.frustumCulled = false;
    this.skyMat = mat; this.skyMesh = sky;
    this.sky.add(sky);

    // stars: the real catalogue (ESA Hipparcos + Tycho-2, from NASA HEASARC), each one a crisp point at its
    // true position, brightness and colour, so they stay sharp at any resolution
    const sm = new THREE.ShaderMaterial({
      uniforms: { uPR: { value: 1 }, uFade: { value: 1 }, uK: { value: 1 }, uFov: { value: 1 } },
      vertexShader: `attribute float mag; attribute vec3 color; varying vec3 vC; varying float vI; varying float vS;
        uniform float uPR; uniform float uK; uniform float uFov;
        void main(){ vec4 mv=modelViewMatrix*vec4(position,1.0); gl_Position=projectionMatrix*mv;
          // brightness from magnitude, compressed the way a long exposure would show it
          float I = 2.2 * pow(10.0, -0.21 * (mag + 1.0)) * uK * uFov;
          // bright stars grow a little (their glow comes from bloom); faint ones stay a single soft pixel
          float s = 1.15 + 2.6 * sqrt(min(I, 4.0));
          vS = s * uPR; gl_PointSize = vS + 1.0;
          vI = I * 2.4 / (s * s * 0.25) ;
          vC = color; }`,
      fragmentShader: `varying vec3 vC; varying float vI; varying float vS; uniform float uFade;
        void main(){ vec2 p=(gl_PointCoord-0.5)*(vS+1.0); float r2=dot(p,p)/(vS*vS*0.25);
          float a=exp(-r2*2.2);
          if(a<0.004) discard;
          gl_FragColor=vec4(vC*vI*a*uFade, 1.0); }`,
      transparent: false, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
    });
    this.starMat = sm;
    import('../assets/bin/stars.js').then(mod => {
      const bin = Uint8Array.from(atob(mod.default), c => c.charCodeAt(0));
      const n = (bin.length / 8) | 0, dv = new DataView(bin.buffer);
      const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), mag = new Float32Array(n);
      const inv = skyRot.clone().transpose(), v = new THREE.Vector3();
      for (let i = 0; i < n; i++) {
        const o = i * 8;
        v.set(dv.getInt16(o, true), dv.getInt16(o + 2, true), dv.getInt16(o + 4, true)).normalize().applyMatrix3(inv).multiplyScalar(800000);
        pos[i * 3] = v.x; pos[i * 3 + 1] = v.y; pos[i * 3 + 2] = v.z;
        mag[i] = bin[o + 6] / 20 - 2;
        const [r, g, b] = bvColor(bin[o + 7] / 100 - 0.4);
        col[i * 3] = r; col[i * 3 + 1] = g; col[i * 3 + 2] = b;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.setAttribute('mag', new THREE.BufferAttribute(mag, 1));
      const stars = new THREE.Points(g, sm); stars.renderOrder = -999; stars.frustumCulled = false;
      this.sky.add(stars);
    }).catch(e => console.warn('stars', e));
  }

  // ------------------------------------------------------------- gas giant + rings
  _buildPlanet() {
    const grp = this.planet = new THREE.Group();
    grp.scale.setScalar(PLANET_R);
    this.root.add(grp);
    // cloud tops from real imagery (Solar System Scope, CC BY 4.0), lit and shadowed by our own shader
    const gasTex = this.tex('assets/tex/8k_jupiter.jpg');
    const u = { uSun: this.sunUniform, uTime: { value: 0 }, uGas: { value: gasTex }, uRingTex: { value: this.ringTex } };
    const mat = logShader({
      uniforms: u,
      vertexShader: LOGV_PARS + `varying vec3 vP; varying vec3 vView;
        void main(){ vP=position; vec4 wp=modelMatrix*vec4(position,1.0);
          vec3 camO=(inverse(modelMatrix)*vec4(cameraPosition,1.0)).xyz; vView=normalize(camO-position);
          gl_Position=projectionMatrix*viewMatrix*wp; ${LOGV} }`,
      fragmentShader: LOGF_PARS + NOISE + RING + `
        uniform vec3 uSun; uniform float uTime; uniform sampler2D uGas; varying vec3 vP; varying vec3 vView;
        void main(){ ${LOGF}
          vec3 p=normalize(vP);
          float lat=asin(clamp(p.y,-1.0,1.0));
          // mirrored longitude + slow differential band drift so it is its own world
          float lon=-atan(p.z,p.x)+uTime*0.002;
          vec2 uv=vec2(lon*0.15915494+0.5, lat*0.31830989+0.5);
          vec2 uv2=vec2(fract(uv.x+0.5), uv.y);
          vec2 dx=dFdx(uv), dy=dFdy(uv), dx2=dFdx(uv2), dy2=dFdy(uv2);
          if(abs(dx2.x)<abs(dx.x)) dx.x=dx2.x; if(abs(dy2.x)<abs(dy.x)) dy.x=dy2.x;
          vec3 col=textureGrad(uGas,uv,dx,dy).rgb;
          // fine turbulence below texture resolution, following the bands
          vec3 q=vec3(cos(lon)*cos(lat),p.y,sin(lon)*cos(lat));
          float det=fbm3(q*vec3(40.0,160.0,40.0));
          col*=0.92+0.16*det;
          // grade: slightly richer ochres, cooler poles
          col=pow(col,vec3(1.12));
          col*=vec3(1.04,0.98,0.92);
          col=mix(col,col*vec3(0.78,0.86,1.0),smoothstep(0.6,1.2,abs(lat)));
          // lighting
          float ndl=dot(p,uSun);
          float diff=smoothstep(-0.12,0.65,ndl);
          vec3 term=mix(vec3(1.0,0.45,0.25),vec3(1.0),smoothstep(-0.05,0.35,ndl));
          // ring shadow
          float sh=1.0;
          if(abs(uSun.y)>0.001){ float t=-p.y/uSun.y; if(t>0.0){ vec3 h=p+uSun*t; sh=1.0-0.82*ringDensity(length(h.xz)); } }
          vec3 lit=col*diff*term*sh*1.15;
          // limb haze
          float fres=pow(1.0-max(0.0,dot(p,normalize(vView))),3.0);
          lit+=vec3(0.45,0.55,0.70)*fres*smoothstep(-0.2,0.5,ndl)*0.55;
          // ringshine on the night side
          lit+=col*vec3(0.05,0.045,0.04)*smoothstep(0.2,-0.3,ndl)*(0.5+0.5*abs(p.y));
          gl_FragColor=vec4(lit,1.0);
        }`,
    });
    this.planetMat = mat;
    const sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 160, 110), mat);
    grp.add(sphere);
    // atmosphere glow shell: brightness from the view ray's closest approach to the planet
    const atm = new THREE.Mesh(new THREE.SphereGeometry(1.06, 96, 64), logShader({
      uniforms: { uSun: this.sunUniform },
      vertexShader: LOGV_PARS + `varying vec3 vP; varying vec3 vCam;
        void main(){ vP=position; vCam=(inverse(modelMatrix)*vec4(cameraPosition,1.0)).xyz;
          gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); ${LOGV} }`,
      fragmentShader: LOGF_PARS + `uniform vec3 uSun; varying vec3 vP; varying vec3 vCam;
        void main(){ ${LOGF}
          vec3 v=normalize(vP-vCam);
          vec3 closest=vCam+v*max(0.0,dot(-vCam,v));
          float b=length(closest);
          if(b<0.995) discard;
          float glow=exp(-(b-1.0)/0.014);
          vec3 ln=normalize(closest);
          float l=smoothstep(-0.3,0.6,dot(ln,uSun));
          float fwd=pow(max(0.0,dot(v,uSun)),6.0);
          vec3 c=vec3(0.42,0.62,0.98)*glow*(l*0.9+fwd*1.6)+vec3(1.0,0.55,0.3)*glow*smoothstep(0.25,-0.1,abs(dot(ln,uSun)))*0.25;
          gl_FragColor=vec4(c,1.0); }`,
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.BackSide,
    }));
    grp.add(atm);

    // rings
    const rg = new THREE.RingGeometry(1.45, 2.8, 512, 8);
    rg.rotateX(-Math.PI / 2);
    const rmat = logShader({
      uniforms: { uSun: this.sunUniform, uFade: { value: 1 }, uRingTex: { value: this.ringTex } },
      vertexShader: LOGV_PARS + `varying vec3 vP; varying vec3 vCam;
        void main(){ vP=position; vCam=(inverse(modelMatrix)*vec4(cameraPosition,1.0)).xyz; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); ${LOGV} }`,
      fragmentShader: LOGF_PARS + NOISE + RING + `uniform vec3 uSun; uniform float uFade; varying vec3 vP; varying vec3 vCam;
        void main(){ ${LOGF}
          float r=length(vP.xz);
          float d=ringDensity(r);
          if(d<0.004) discard;
          vec3 col=ringColor(r);
          // planet shadow
          float sh=1.0;
          float b=dot(vP,uSun);
          if(b<0.0){ vec3 c=vP-b*uSun; float dd=length(c); sh=smoothstep(0.985,1.03,dd); }
          vec3 v=normalize(vCam-vP);
          bool litSide = sign(vCam.y)==sign(uSun.y);
          float fwd=pow(max(0.0,dot(-v,uSun)),5.0);
          float back= litSide ? 1.0 : 0.22 + 0.9*(1.0-d);
          float spec=0.5*pow(max(0.0,dot(reflect(-uSun,vec3(0.0,1.0,0.0)),v)),12.0);
          vec3 lit=col*(back*0.62*(0.35+0.65*min(1.0,abs(uSun.y)*3.0))+fwd*2.0*(1.0-d*0.6)+spec*0.5)*sh;
          // faint planetshine on the shadowed part
          lit+=col*0.035*(1.0-sh);
          float a=d*0.92;
          // fade when seen exactly edge-on from very close
          gl_FragColor=vec4(lit*uFade, a*uFade);
        }`,
      transparent: true, side: THREE.DoubleSide, depthWrite: false,
    });
    this.ringMat = rmat;
    const rings = new THREE.Mesh(rg, rmat);
    rings.renderOrder = 2;
    grp.add(rings);

    // a small distant shepherd moon for composition
    const m2 = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), this._moonMat(0.50, 0.46, 0.42, 3.0, 2.1));
    m2.position.set(-3.2, 0.25, -2.4); m2.scale.setScalar(0.06);
    grp.add(m2);
  }

  // icy moon: USGS Voyager/Galileo mosaic as albedo + height, tinted per moon
  _moonMat(r, g, b, crack = 1, spin = 0) {
    return logShader({
      uniforms: { uSun: this.sunUniform, uBase: { value: new THREE.Color(r, g, b) }, uCrack: { value: crack }, uIce: { value: this.iceTex }, uSpin: { value: spin } },
      vertexShader: LOGV_PARS + `varying vec3 vP; void main(){ vP=position;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); ${LOGV} }`,
      fragmentShader: LOGF_PARS + NOISE + `uniform vec3 uSun; uniform vec3 uBase; uniform float uCrack; uniform sampler2D uIce; uniform float uSpin; varying vec3 vP;
        float ice(vec2 uv, vec2 dx, vec2 dy){ return textureGrad(uIce,uv,dx,dy).r; }
        void main(){ ${LOGF}
          vec3 p=normalize(vP);
          float lat=asin(clamp(p.y,-1.0,1.0));
          float lon=atan(p.z,p.x)+uSpin;
          vec2 uv=vec2(lon*0.15915494+0.5, lat*0.31830989+0.5);
          vec2 uv2=vec2(fract(uv.x+0.5),uv.y);
          vec2 dx=dFdx(uv), dy=dFdy(uv), dx2=dFdx(uv2), dy2=dFdy(uv2);
          if(abs(dx2.x)<abs(dx.x)) dx.x=dx2.x; if(abs(dy2.x)<abs(dy.x)) dy.x=dy2.x;
          float h=ice(uv,dx,dy);
          // the mosaic has no data at the poles: fade to a noise-filled average there
          float pole=smoothstep(1.2,1.42,abs(lat));
          float n=fbm(p*6.0*uCrack);
          h=mix(h,0.58+0.08*n,pole);
          // slope from the image (as a height map) for relief
          vec2 e=vec2(1.0/8192.0,1.0/4096.0)*1.5;
          float hx=mix(ice(uv+vec2(e.x,0.0),dx,dy),h,pole), hy=mix(ice(uv+vec2(0.0,e.y),dx,dy),h,pole);
          vec3 east=normalize(vec3(-sin(lon),0.0,cos(lon))), north=normalize(cross(east,p));
          vec3 nn=normalize(p-(east*(hx-h)+north*(hy-h))*9.0);
          // albedo: dark lineae are reddish salts, bright plains are blue-white ice
          float a=smoothstep(0.25,0.8,h);
          vec3 col=mix(vec3(0.42,0.24,0.15)*uBase*1.1, uBase, a);
          col*=0.85+0.25*h;
          float ndl=dot(nn,uSun);
          float diff=max(0.0,ndl);
          // soft terminator from ice subsurface scattering
          diff=mix(diff, smoothstep(-0.08,0.25,dot(p,uSun))*0.25, 0.15);
          vec3 lit=col*diff*1.9 + col*0.012;
          // thin bright limb
          gl_FragColor=vec4(lit,1.0);
        }`,
    });
  }

  _buildYs() {
    const m = new THREE.Mesh(new THREE.SphereGeometry(1, 128, 96), this._moonMat(0.84, 0.88, 0.95, 1.0, 0.6));
    m.scale.setScalar(YS_R); m.position.copy(POS.ys);
    this.ys = m; this.root.add(m);
  }

  // ------------------------------------------------------------- station
  _buildStation() {
    const st = this.station = new THREE.Group();
    st.position.copy(POS.station);
    // orient the station so its docking arm faces roughly toward the planet
    st.lookAt(new THREE.Vector3(0, 0, 0));
    this.root.add(st);
    const metal = pbr('MetalPlates001', { repeat: [2, 2], color: 0xd0d0cc, roughness: 0.9, metalness: 0.5, envMap: this.hwEnv, envMapIntensity: 0.4 });
    const dark = pbr('MetalPlates004', { repeat: [3, 3], color: 0x8a9096, roughness: 0.9, envMap: this.hwEnv, envMapIntensity: 0.4 });
    this.hab = new THREE.Group(); st.add(this.hab); this.hab2 = new THREE.Group(); st.add(this.hab2);
    // Halvard station: NASA's Gateway (PPE + HALO + ESPRIT + modules), scaled up
    this.gatewayPos = new THREE.Vector3(-20, -10, -100);
    loadModel('gateway', g => {
      const m = prepModel(g.scene, this.hwEnv, 0.5);
      m.scale.setScalar(6);
      m.rotation.set(0, Math.PI / 2, 0);
      m.position.copy(this.gatewayPos);
      st.add(m); this.gateway = m;
    });
    // docking arm: out along +x at the front
    // a truss boom from Gateway's forward port out to the Wren's dorsal hatch
    const armMat = pbr('Metal032', { color: 0x9aa0a6, roughness: 0.8, envMap: this.hwEnv, envMapIntensity: 0.6 });
    // the Wren is 300 m of ship: she rides clear of the station at the end of a long boom
    const AX0 = 18, AX1 = 153;
    const arm = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 1.6, AX1 - AX0, 16), armMat); arm.rotation.z = Math.PI / 2; arm.position.set((AX0 + AX1) / 2, 7.5, -176); st.add(arm);
    for (let k = 0; k < 11; k++) { const r = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.2, 1.2, 16), dark); r.rotation.z = Math.PI / 2; r.position.set(26 + k * 12, 7.5, -176); st.add(r); }
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 3.4, 6, 24), metal); collar.rotation.z = Math.PI / 2; collar.position.set(AX1 - 1, 7.5, -176); st.add(collar);
    // dock point: the Wren lies along the boom's end, nose along station -z
    this.dockLocal = new THREE.Vector3(178, -2.2, -178);
    // lights
    this.navLights = [];
    const mk = (c, x, y, z, s = 2.2, blink = 0) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(s, 12, 8), new THREE.MeshBasicMaterial({ color: c }));
      m.position.set(x, y, z); st.add(m); this.navLights.push({ m, blink, base: new THREE.Color(c) }); return m;
    };
    // floodlight on the arm
    mk(new THREE.Color(3, 2.6, 2), 140, 9.5, -176, 0.5, 0);
    const flood = new THREE.SpotLight(0xffe2b8, 500, 120, 0.7, 0.6, 2);
    flood.position.set(138, 11, -168); flood.target.position.set(155, -2, -186); st.add(flood); st.add(flood.target);
    this.stationLights = [flood];
    // station glow halo (for long shots)
    st.traverse(o => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; } });
  }
  dockWorld(out = new THREE.Vector3()) { this.station.updateMatrixWorld(); return out.copy(this.dockLocal).applyMatrix4(this._stationWorldMatrix()); }
  _stationWorldMatrix() { // station matrix in WORLD coordinates (not scene)
    const m = new THREE.Matrix4().compose(this.station.position, this.station.quaternion, this.station.scale);
    return m;
  }
  stationQuat() { return this.station.quaternion.clone(); }

  // ------------------------------------------------------------- debris in the ring
  _buildDebris() {
    const variants = [];
    for (let v = 0; v < 3; v++) {
      const g = new THREE.IcosahedronGeometry(1, 2);
      const p = g.attributes.position;
      const seed = v * 17.3;
      for (let i = 0; i < p.count; i++) {
        tmpV.fromBufferAttribute(p, i);
        const n = Math.sin(tmpV.x * 3.1 + seed) * Math.cos(tmpV.y * 2.7 + seed) * 0.18 + Math.sin(tmpV.z * 5.3 + seed * 2) * 0.09 + Math.sin((tmpV.x + tmpV.z) * 9.0) * 0.04;
        tmpV.multiplyScalar(1 + n); tmpV.y *= 0.75 + v * 0.1;
        p.setXYZ(i, tmpV.x, tmpV.y, tmpV.z);
      }
      g.computeVertexNormals();
      variants.push(g);
    }
    const iceTex = noiseTexture(256, [200, 196, 188], 40);
    const mat = new THREE.MeshStandardMaterial({ color: 0xd8d2c6, roughness: 0.85, metalness: 0.0, map: iceTex, bumpMap: iceTex, bumpScale: 2 });
    this.debris = [];
    const center = POS.seamCenter, rc = Math.hypot(center.x, center.z), ac = Math.atan2(center.z, center.x);
    const per = 1100;
    // place every rock first, rejecting any spot that would touch a rock already placed (bounding spheres, grid hash)
    const cell = 140, grid = new Map(), key = (x, y, z) => x + ',' + y + ',' + z;
    const fits = (p, r) => {
      const cx = Math.floor(p.x / cell), cy = Math.floor(p.y / cell), cz = Math.floor(p.z / cell);
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
        const list = grid.get(key(cx + i, cy + j, cz + k)); if (!list) continue;
        for (const o of list) if (o.p.distanceTo(p) < o.r + r + 0.5) return false;
      }
      return true;
    };
    const all = [];
    for (let tries = 0; all.length < per * 3 && tries < per * 30; tries++) {
      let dr;
      const roll = Math.random();
      if (roll < 0.1) dr = (Math.random() - 0.5) * 380;          // inside the gap
      else dr = (Math.random() < 0.5 ? -1 : 1) * (200 + Math.pow(Math.random(), 0.7) * 1500);
      const da = (Math.random() - 0.5) * 2600 / rc;
      const r = rc + dr, a = ac + da;
      const y = (Math.random() - 0.5) * (Math.abs(dr) < 200 ? 140 : 60) * (Math.random() < 0.2 ? 3 : 1);
      const p = new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r);
      const big = Math.random() < 0.04;
      const sc = big ? 18 + Math.random() * 30 : 0.6 + Math.pow(Math.random(), 3) * 12;
      const s = new THREE.Vector3(sc, sc * (0.7 + Math.random() * 0.5), sc);
      const rad = 1.2 * Math.max(s.x, s.y, s.z);   // rock meshes are normalised to radius 1.15
      if (!fits(p, rad)) continue;
      // cells are 140 m; two of the biggest rocks touch within ~139 m, so the neighbouring cells cover every contact
      const k = key(Math.floor(p.x / cell), Math.floor(p.y / cell), Math.floor(p.z / cell));
      (grid.get(k) || grid.set(k, []).get(k)).push({ p, r: rad });
      all.push({ p, s, q: new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.random() * 6, Math.random() * 6, Math.random() * 6)) });
    }
    for (let v = 0; v < 3; v++) {
      const mine = all.filter((_, i) => i % 3 === v);
      const im = new THREE.InstancedMesh(variants[v], mat, mine.length);
      const m = new THREE.Matrix4();
      const data = [];
      for (let i = 0; i < mine.length; i++) {
        const { p, s, q } = mine[i];
        m.compose(p, q, s); im.setMatrixAt(i, m);
        data.push({ p, q, s, w: new THREE.Vector3().randomDirection().multiplyScalar(0.05 + Math.random() * 0.2) });
      }
      im.frustumCulled = false;
      im.userData.data = data;
      this.root.add(im);
      this.debris.push(im);
    }
    this.debrisVisible = false;
    this.debris.forEach(d => d.visible = false);
    // swap in photogrammetry rock scans (Poly Haven moon rocks, CC0) once they load
    ['p_rock_a', 'p_rock_b', 'p_rock_c'].forEach((name, v) => loadGLTF(name).then(g => {
      let mesh = null; g.scene.traverse(o => { if (o.isMesh && !mesh) mesh = o; });
      const geo = bakeGeometry(mesh);
      geo.computeBoundingSphere(); const bs = geo.boundingSphere;
      geo.translate(-bs.center.x, -bs.center.y, -bs.center.z); geo.scale(1.15 / bs.radius, 1.15 / bs.radius, 1.15 / bs.radius);
      const src = mesh.material;
      const m = new THREE.MeshStandardMaterial({ map: src.map, normalMap: src.normalMap, roughnessMap: src.roughnessMap, roughness: 1, metalness: 0,
        color: new THREE.Color(1.25, 1.2, 1.12), normalScale: new THREE.Vector2(1.4, 1.4) });
      const im = this.debris[v]; im.geometry.dispose(); im.geometry = geo; im.material = m;
    }).catch(e => console.warn(name, e)));
  }
  setDebris(on) { this.debrisVisible = on; this.debris.forEach(d => d.visible = on); }

  // ------------------------------------------------------------- the structure at Ys (hidden until the end)
  _buildStructure() {
    const grp = this.structure = new THREE.Group();
    grp.position.copy(POS.ys);
    // tilt the ring so it is hidden behind the moon's night side from the approach
    grp.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), SUN_DIR.clone().add(new THREE.Vector3(0.15, 0.35, 0.2)).normalize());
    this.root.add(grp);
    const N = 420, R = 1900;
    const segGeo = new THREE.BoxGeometry(1, 1, 1);
    const segMat = new THREE.MeshStandardMaterial({ color: 0x15171a, metalness: 0.85, roughness: 0.35 });
    const glowMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: true });
    const segs = new THREE.InstancedMesh(segGeo, segMat, N);
    const glows = new THREE.InstancedMesh(segGeo, glowMat, N);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    for (let i = 0; i < N; i++) {
      const a = i / N * Math.PI * 2;
      p.set(Math.cos(a) * R, 0, Math.sin(a) * R);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -a);
      s.set(46, 70 + (i % 7 === 0 ? 60 : 0), 26);
      m.compose(p, q, s); segs.setMatrixAt(i, m);
      p.set(Math.cos(a) * (R - 14), (i % 7 === 0 ? 10 : 0), Math.sin(a) * (R - 14));
      s.set(4, 60 + (i % 7 === 0 ? 60 : 0), 24.5);
      m.compose(p, q, s); glows.setMatrixAt(i, m);
      glows.setColorAt(i, new THREE.Color(0, 0, 0));
    }
    segs.frustumCulled = glows.frustumCulled = false;
    grp.add(segs, glows);
    this.structGlow = glows; this.structN = N;
    // inner lattice ring
    const inner = new THREE.Mesh(new THREE.TorusGeometry(R * 0.93, 6, 8, 360), new THREE.MeshStandardMaterial({ color: 0x0c0d0f, metalness: 0.9, roughness: 0.3 }));
    inner.rotation.x = Math.PI / 2; grp.add(inner);
    // glow sheet that fills the ring once it wakes
    const sheet = new THREE.Mesh(new THREE.RingGeometry(R * 0.4, R * 0.98, 128, 1), logShader({
      uniforms: { uOn: { value: 0 }, uTime: { value: 0 } },
      vertexShader: LOGV_PARS + `varying vec2 vUv; varying vec3 vP; void main(){ vUv=uv; vP=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); ${LOGV} }`,
      fragmentShader: LOGF_PARS + NOISE + `uniform float uOn; uniform float uTime; varying vec3 vP;
        void main(){ ${LOGF} float r=length(vP.xy)/${(R).toFixed(1)}; float a=atan(vP.y,vP.x);
          float w=0.5+0.5*sin(r*60.0-uTime*1.6+snoise(vec3(vP.xy*0.002,uTime*0.05))*3.0);
          float fade=smoothstep(0.4,0.75,r)*smoothstep(1.0,0.9,r);
          vec3 c=mix(vec3(0.2,0.7,1.0),vec3(1.0,0.85,0.6),w)*fade*(0.08+0.12*w)*uOn;
          gl_FragColor=vec4(c,1.0); }`,
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    }));
    sheet.rotation.x = -Math.PI / 2; grp.add(sheet);
    this.structSheet = sheet;
    this.structWake = -1; // <0 dormant
  }
  wakeStructure() { this.structWake = 0; }

  // ------------------------------------------------------------- relay buoy
  _buildBuoy() {
    const b = this.buoy = new THREE.Group();
    b.position.copy(POS.buoy);
    b.lookAt(POS.ysFar);
    // relay: NASA TDRS model, dishes turned to face +z (the direction it should be listening)
    const solar = pbr('SolarPanel002', { repeat: [6, 2], roughness: 0.6, envMap: this.hwEnv, envMapIntensity: 0.6 });
    loadModel('tdrs', g => {
      const m = prepModel(g.scene, this.hwEnv, 0.5);
      m.traverse(o => { if (o.isMesh && o.material.color && o.material.color.b > o.material.color.r * 1.3) o.material = solar; });
      m.scale.setScalar(40); m.rotation.x = Math.PI / 2;
      b.add(m);
    });
    this.buoyLight = new THREE.Mesh(new THREE.SphereGeometry(0.6, 8, 6), new THREE.MeshBasicMaterial({ color: new THREE.Color(10, 1, 0.5) }));
    this.buoyLight.position.set(0, -6, 2); b.add(this.buoyLight);
    this.root.add(b);
  }

  // ------------------------------------------------------------- speed dust around the ship
  _buildDust() {
    const N = 1600, pos = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) pos.set([(Math.random() - 0.5) * 600, (Math.random() - 0.5) * 600, (Math.random() - 0.5) * 600], i * 3);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.dustMat = new THREE.ShaderMaterial({
      uniforms: { uOff: { value: new THREE.Vector3() }, uAmt: { value: 0.3 }, uPR: { value: Math.min(2, devicePixelRatio) } },
      vertexShader: LOGV_PARS + `uniform vec3 uOff; uniform float uPR; varying float vA;
        void main(){ vec3 p=mod(position-uOff+300.0,600.0)-300.0; vec4 mv=modelViewMatrix*vec4(p,1.0);
          gl_Position=projectionMatrix*mv; float d=length(mv.xyz); vA=smoothstep(300.0,60.0,d)*smoothstep(8.0,30.0,d);
          gl_PointSize=max(1.0,2.2*uPR*60.0/max(d,20.0)); ${LOGV} }`,
      fragmentShader: LOGF_PARS + `uniform float uAmt; varying float vA; void main(){ ${LOGF} vec2 c=gl_PointCoord-0.5; float a=smoothstep(0.5,0.0,length(c))*vA*uAmt; gl_FragColor=vec4(vec3(0.9,0.88,0.82)*a,1.0); }`,
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    });
    this.dust = new THREE.Points(g, this.dustMat); this.dust.frustumCulled = false;
    this.scene.add(this.dust);
    this.dustOff = new THREE.Vector3();
  }

  // ------------------------------------------------------------- per frame
  update(dt, shipPos, shipQuat, camera) {
    this.time += dt;
    const inv = tmpQ.copy(shipQuat).invert();
    this.root.quaternion.copy(inv);
    this.root.position.copy(shipPos).negate().applyQuaternion(inv);
    this.sky.quaternion.copy(inv);
    camera.getWorldPosition(this.sky.position);
    // sun direction in scene (ship) space
    const sunScene = tmpV.copy(SUN_DIR).applyQuaternion(inv);
    this.sunScene = sunScene.clone();
    this.sun.position.copy(sunScene).multiplyScalar(60);
    this.sun.target.position.set(0, 0, 0);
    this.planetMat.uniforms.uTime.value = this.time;
    // station motion
    this.hab.rotation.z += dt * 0.05;
    this.hab2.rotation.z -= dt * 0.08;
    for (const l of this.navLights) {
      if (!l.blink) continue;
      const on = l.blink === 1 ? (this.time % 1.6) < 0.25 : l.blink === 2 ? (this.time % 2.3) < 0.08 || ((this.time % 2.3) > 0.2 && (this.time % 2.3) < 0.27) : 0.6 + 0.4 * Math.sin(this.time * 2 + l.m.position.x);
      l.m.material.color.copy(l.base).multiplyScalar(on === true ? 1 : on === false ? 0.02 : on);
    }
    this.buoyLight.visible = (this.time % 2) < 0.15;
    // debris tumble (cheap: only when visible)
    if (this.debrisVisible) {
      const m = this._dm || (this._dm = new THREE.Matrix4()), q = this._dq || (this._dq = new THREE.Quaternion()), e = this._de || (this._de = new THREE.Euler());
      this._dk = ((this._dk || 0) + 1) % this.debris.length; // one batch per frame: the tumble is slow
      { const im = this.debris[this._dk];
        const data = im.userData.data;
        for (let i = 0; i < data.length; i++) {
          const d = data[i];
          q.setFromEuler(e.set(d.w.x * this.time, d.w.y * this.time, d.w.z * this.time));
          q.premultiply(d.q);
          m.compose(d.p, q, d.s); im.setMatrixAt(i, m);
        }
        im.instanceMatrix.needsUpdate = true;
      }
    }
    // dust: offset by ship position, in world orientation
    this.dust.quaternion.copy(inv);
    this.dustMat.uniforms.uOff.value.copy(shipPos);
    // structure awakening
    if (this.structWake >= 0) {
      this.structWake += dt;
      const N = this.structN, c = new THREE.Color();
      for (let i = 0; i < N; i++) {
        const a = i / N;
        const dist = Math.min(Math.abs(a - 0.25), 1 - Math.abs(a - 0.25)) * 2; // starts at one point, spreads both ways
        const t = this.structWake * 0.09 - dist;
        const on = Math.max(0, Math.min(1, t * 3));
        const flick = on > 0 && on < 1 ? (Math.random() < 0.5 ? 1 : 0.3) : 1;
        const pulse = 0.75 + 0.25 * Math.sin(this.time * 1.4 - a * 40.0);
        c.setRGB(0.5 * on * flick * pulse * 6, 0.85 * on * flick * pulse * 6, 1.0 * on * flick * pulse * 6);
        if (i % 7 === 0) c.setRGB(on * 9, on * 7, on * 4.5);
        this.structGlow.setColorAt(i, c);
      }
      this.structGlow.instanceColor.needsUpdate = true;
      this.structSheet.material.uniforms.uOn.value = Math.min(1, Math.max(0, this.structWake * 0.09 - 0.6));
      this.structSheet.material.uniforms.uTime.value = this.time;
    }
  }

  // ray vs world bodies (world coords), for sun occlusion & sensors
  occludesSun(shipPos) {
    for (const [c, r] of [[new THREE.Vector3(0, 0, 0), PLANET_R], [POS.ys, YS_R]]) {
      const oc = tmpV.copy(shipPos).sub(c);
      const b = oc.dot(SUN_DIR), cc = oc.lengthSq() - r * r;
      if (cc < 0) return true;
      if (b < 0 && b * b - cc > 0) return true;
    }
    return false;
  }
}

// ------------------------------------------------------------- procedural textures
export function panelTexture(size, base, line, cells, grime = true) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = base; g.fillRect(0, 0, size, size);
  // subtle noise
  const img = g.getImageData(0, 0, size, size), d = img.data;
  for (let i = 0; i < d.length; i += 4) { const n = (Math.random() - 0.5) * 14; d[i] += n; d[i + 1] += n; d[i + 2] += n; }
  g.putImageData(img, 0, 0);
  const cs = size / cells;
  g.strokeStyle = line; g.lineWidth = Math.max(1, size / 340);
  for (let y = 0; y < cells; y++) for (let x = 0; x < cells; x++) {
    if (Math.random() < 0.15) continue;
    const w = Math.random() < 0.3 ? 2 : 1, h = Math.random() < 0.3 ? 2 : 1;
    g.strokeRect(x * cs + 1, y * cs + 1, cs * w - 2, cs * h - 2);
    if (Math.random() < 0.25) { g.fillStyle = 'rgba(0,0,0,0.06)'; g.fillRect(x * cs + 2, y * cs + 2, cs * w - 4, cs * h - 4); }
  }
  if (grime) {
    for (let i = 0; i < 40; i++) {
      const x = Math.random() * size, y = Math.random() * size, r = Math.random() * size * 0.12;
      const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, 'rgba(30,25,20,0.08)'); gr.addColorStop(1, 'rgba(30,25,20,0)');
      g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2);
    }
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
function windowTexture() {
  const c = document.createElement('canvas'); c.width = 512; c.height = 128; const g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, 512, 128);
  for (let x = 0; x < 512; x += 12) { if (Math.random() < 0.75) { g.fillStyle = Math.random() < 0.2 ? '#ffe6c0' : '#c08a4c'; g.fillRect(x + 3, 58, 6, 9); } }
  for (let x = 0; x < 512; x += 64) { g.fillStyle = '#ffffff'; g.fillRect(x + 30, 20, 2, 2); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function solarTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d');
  g.fillStyle = '#1b2742'; g.fillRect(0, 0, 256, 256);
  g.strokeStyle = '#7b8aa5'; g.lineWidth = 1;
  for (let i = 0; i <= 256; i += 16) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 256); g.stroke(); g.beginPath(); g.moveTo(0, i); g.lineTo(256, i); g.stroke(); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(6, 2); return t;
}
export function noiseTexture(size, rgb, amp) {
  const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d');
  const img = g.createImageData(size, size), d = img.data;
  for (let i = 0; i < d.length; i += 4) { const n = (Math.random() - 0.5) * amp; d[i] = rgb[0] + n; d[i + 1] = rgb[1] + n; d[i + 2] = rgb[2] + n; d[i + 3] = 255; }
  g.putImageData(img, 0, 0);
  // blotches
  for (let i = 0; i < 60; i++) { g.fillStyle = `rgba(${Math.random() < .5 ? '90,80,70' : '255,255,255'},${Math.random() * 0.12})`; g.beginPath(); g.arc(Math.random() * size, Math.random() * size, Math.random() * size * 0.1, 0, 7); g.fill(); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; return t;
}

// star colour from B-V: blackbody temperature (Ballesteros 2012), then an sRGB-ish tint normalised to unit luminance
function bvColor(bv) {
  bv = Math.max(-0.4, Math.min(2.0, bv));
  const T = 4600 * (1 / (0.92 * bv + 1.7) + 1 / (0.92 * bv + 0.62));
  const t = T / 100;
  let r, g, b;
  if (t <= 66) { r = 255; g = 99.47 * Math.log(t) - 161.12; b = t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04; }
  else { r = 329.7 * Math.pow(t - 60, -0.1332); g = 288.12 * Math.pow(t - 60, -0.0755); b = 255; }
  r = Math.max(0, Math.min(255, r)) / 255; g = Math.max(0, Math.min(255, g)) / 255; b = Math.max(0, Math.min(255, b)) / 255;
  // to linear, soften the saturation (the eye sees star colour faintly), normalise brightness
  const lin = c => Math.pow(c, 2.2);
  r = lin(r); g = lin(g); b = lin(b);
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const k = 0.55;
  r = l + (r - l) * k; g = l + (g - l) * k; b = l + (b - l) * k;
  return [r / l, g / l, b / l];
}
