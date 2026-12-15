import * as THREE from 'three';

// replaces any non-finite / absurd HDR value before bloom, so one bad pixel can never bloom into a black block
export const SanitizeShader = {
  uniforms: { tDiffuse: { value: null } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; varying vec2 vUv;
    void main(){ vec4 c = texture2D(tDiffuse, vUv);
      bvec4 bad = bvec4(c.r != c.r || c.r > 6.0e4, c.g != c.g || c.g > 6.0e4, c.b != c.b || c.b > 6.0e4, c.a != c.a);
      if (any(bad)) c = vec4(0.0, 0.0, 0.0, 1.0);
      gl_FragColor = vec4(min(max(c.rgb, 0.0), vec3(48.0)), 1.0); }`,
};

export const GradeShader = {
  uniforms: {
    tDiffuse: { value: null }, uTime: { value: 0 }, uAspect: { value: 1 },
    uSun: { value: new THREE.Vector2(-9, -9) }, uSunVis: { value: 0 },
    uVignette: { value: 0.55 }, uGrain: { value: 0.035 }, uCA: { value: 0.0025 }, uFlash: { value: 0 }, uRed: { value: 0 },
  },
  vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uTime, uAspect, uSunVis, uVignette, uGrain, uCA, uFlash, uRed; uniform vec2 uSun; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453); }
    void main(){
      vec2 uv=vUv, c=uv-0.5; float r=length(c*vec2(uAspect,1.0))/uAspect*1.4;
      vec2 off=c*uCA*(0.5+r);
      vec3 col=vec3(texture2D(tDiffuse,uv-off).r, texture2D(tDiffuse,uv).g, texture2D(tDiffuse,uv+off).b);
      if(uSunVis>0.001){
        vec2 d=uv-uSun; d.x*=uAspect;
        float streak=exp(-abs(d.y)*300.0)*exp(-abs(d.x)*2.2);
        col+=vec3(0.45,0.62,1.0)*streak*0.55*uSunVis;
        float glow=exp(-length(d)*9.0);
        col+=vec3(1.0,0.85,0.7)*glow*0.25*uSunVis;
        vec2 ax=vec2(0.5)-uSun;
        float ks[6]; ks[0]=0.45; ks[1]=0.72; ks[2]=1.05; ks[3]=1.32; ks[4]=1.7; ks[5]=2.1;
        float ss[6]; ss[0]=0.018; ss[1]=0.05; ss[2]=0.012; ss[3]=0.085; ss[4]=0.035; ss[5]=0.14;
        for(int i=0;i<6;i++){
          vec2 gp=uSun+ax*ks[i]; vec2 dd=(uv-gp); dd.x*=uAspect;
          float l=length(dd);
          float ring=smoothstep(ss[i],ss[i]*0.85,l)*(0.35+0.65*smoothstep(ss[i]*0.4,ss[i],l));
          vec3 gc=mix(vec3(0.3,0.6,1.0),vec3(1.0,0.6,0.3),float(i)/5.0);
          col+=gc*ring*0.05*uSunVis;
        }
      }
      // split toning
      float l=dot(col,vec3(0.299,0.587,0.114));
      col=mix(col,col*vec3(0.9,1.0,1.08),(1.0-smoothstep(0.0,0.5,l))*0.35);
      col=mix(col,col*vec3(1.05,1.0,0.94),smoothstep(0.5,1.0,l)*0.4);
      col=mix(col,col*vec3(1.25,0.55,0.5),uRed);
      col*=mix(1.0,smoothstep(1.25,0.25,r),uVignette);
      col+=(h(uv*vec2(1920.0,1080.0)+fract(uTime*7.13))-0.5)*uGrain;
      col+=uFlash;
      gl_FragColor=vec4(col,1.0);
    }`,
};

