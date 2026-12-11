// Shared GLSL snippets
export const NOISE = /* glsl */`
vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float snoise(vec3 v){
  const vec2 C=vec2(1.0/6.0,1.0/3.0);
  const vec4 D=vec4(0.0,0.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy));
  vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz);
  vec3 l=1.0-g;
  vec3 i1=min(g.xyz,l.zxy);
  vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx;
  vec3 x2=x0-i2+C.yyy;
  vec3 x3=x0-D.yyy;
  i=mod289(i);
  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
  float n_=0.142857142857;
  vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z);
  vec4 x_=floor(j*ns.z);
  vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy;
  vec4 y=y_*ns.x+ns.yyyy;
  vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy);
  vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0;
  vec4 s1=floor(b1)*2.0+1.0;
  vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy;
  vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x);
  vec3 p1=vec3(a0.zw,h.y);
  vec3 p2=vec3(a1.xy,h.z);
  vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x;p1*=norm.y;p2*=norm.z;p3*=norm.w;
  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0);
  m=m*m;
  return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}
float fbm(vec3 p){ float a=0.5, s=0.0; for(int i=0;i<5;i++){ s+=a*snoise(p); p=p*2.03+vec3(1.7,9.2,3.1); a*=0.5; } return s; }
float fbm3(vec3 p){ float a=0.5, s=0.0; for(int i=0;i<3;i++){ s+=a*snoise(p); p=p*2.11+vec3(4.1,1.3,7.7); a*=0.5; } return s; }
float hash13(vec3 p){ p=fract(p*0.1031); p+=dot(p,p.zyx+31.32); return fract((p.x+p.y)*p.z); }
float hash11(float p){ p=fract(p*0.1031); p*=p+33.33; p*=p+p; return fract(p); }
`;

// ring optical density by radius (in planet radii). Profile sampled from a real ring photo-strip,
// remapped so its big division lines up with the gameplay gap (x 0.52–0.575) the ship flies through.
export const RING = /* glsl */`
uniform sampler2D uRingTex;
float ringU(float x){
  return x<0.5475 ? 0.058+x*(0.635/0.5475) : 0.693+(x-0.5475)*(0.257/0.4525);
}
vec4 ringSample(float r){
  float x=(r-1.45)/(2.8-1.45);
  if(x<0.0||x>1.0) return vec4(0.0);
  return texture2D(uRingTex, vec2(ringU(x),0.5));
}
float ringDensity(float r){
  float x=(r-1.45)/(2.8-1.45);
  if(x<0.0||x>1.0) return 0.0;
  float d=ringSample(r).a;
  // the navigable gap: guaranteed clear, whatever the photo says
  d*=1.0-smoothstep(0.515,0.525,x)*(1.0-smoothstep(0.57,0.58,x))*0.97;
  // sub-texel grain for close passes
  float grain = hash11(floor(r*9000.0));
  d*= 0.86 + 0.24*grain;
  d*= smoothstep(0.0,0.02,x)*smoothstep(1.0,0.97,x);
  return clamp(d,0.0,1.0);
}
vec3 ringColor(float r){
  vec4 t=ringSample(r);
  vec3 c=t.rgb*vec3(3.4,3.1,2.8);
  c=mix(c,vec3(dot(c,vec3(0.3,0.5,0.2))),0.25);
  c*=0.9+0.2*hash11(floor(r*4000.0));
  return min(c,vec3(1.4));
}
`;

export const LOGV_PARS = `#include <common>\n#include <logdepthbuf_pars_vertex>\n`;
export const LOGV = `\n#include <logdepthbuf_vertex>\n`;
export const LOGF_PARS = `#include <logdepthbuf_pars_fragment>\n`;
export const LOGF = `\n#include <logdepthbuf_fragment>\n`;
