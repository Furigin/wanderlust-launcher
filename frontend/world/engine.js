// Живой мир на фоне лаунчера. Движок взят с сайта сезона (сайты/wanderlust/site/engine.js), мир world.bin собирается там же.
// Своё, чего на сайте нет: World.dive() (камера ныряет в портал), World.stop() (выключить совсем и отдать память),
// World.hour (время суток на главной), World.limit (потолок кадров), World.onSlow (видеокарта не тянет). Включает всё это scene.js.
// Тут считается то, что меняется: солнце и тени, небо, туман, вода с отражением, лучи света, свечение ярких мест, облака, частицы.
//   World.start(canvas)        запустить
//   World.path(0..1)           пролёт камеры на главной, по прокрутке
//   World.scene("players")     вид раздела (без перелёта, сменой кадра)
//   World.pause(true)          не рисовать
// Ракурсы: FLIGHT и SCENES. Цвета времени суток: SKIES.
const World = (() => {
const mix = (a, b, t) => a + (b - a) * t, mix3 = (a, b, t) => a.map((v, i) => mix(v, b[i], t)), clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => { x = clamp((x - a) / (b - a)); return x * x * (3 - 2 * x); };
const norm = (v) => { const l = Math.hypot(...v) || 1; return v.map((c) => c / l); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const SEA = WORLD.sea;

// ---------- Время суток. Цвета яркостные, не экранные: 1 это белый лист на свету ----------
// sun: куда светит и цвет; zen, hor, glow: зенит, горизонт, сияние вокруг солнца; amb, low: свет от неба и от земли; lamp: огни; star: звёзды; ex: экспозиция
const SKIES = {
  sunset: { dir: [-.60, .235, -.60], sun: [7.6, 3.7, 1.45], zen: [.075, .17, .40], hor: [.80, .36, .22], glow: [1.75, .66, .20], amb: [.40, .44, .66], low: [.30, .19, .13], fog: .0052, lamp: .75, star: 0, ex: .95, ray: 1 },
  dusk: { dir: [-.66, .06, -.62], sun: [1.6, .55, .25], zen: [.030, .060, .17], hor: [.52, .24, .20], glow: [.95, .32, .14], amb: [.17, .20, .36], low: [.09, .07, .08], fog: .0056, lamp: 1, star: .35, ex: 1.25, ray: .6 },
  night: { dir: [.52, .62, .42], sun: [.34, .52, .92], zen: [.008, .017, .052], hor: [.045, .095, .17], glow: [.05, .09, .16], amb: [.052, .085, .17], low: [.022, .028, .044], fog: .0050, lamp: 1, star: 1, ex: 1.75, ray: .35 },
  dawn: { dir: [.70, .17, -.46], sun: [7.8, 3.9, 2.0], zen: [.12, .27, .60], hor: [1.10, .60, .46], glow: [1.9, .85, .42], amb: [.36, .44, .74], low: [.38, .28, .25], fog: .0040, lamp: .4, star: 0, ex: .80, ray: .8 },
  gate: { dir: [-.50, .16, -.70], sun: [1.5, .80, .75], zen: [.022, .055, .13], hor: [.16, .28, .36], glow: [.40, .34, .36], amb: [.11, .17, .27], low: [.05, .06, .08], fog: .0068, lamp: 1, star: .5, ex: 1.45, ray: .8 },
};
// ---------- Камера: откуда, куда смотрит, угол, время суток, сдвиг картинки; m: то же для вертикального экрана ----------
// via: через какую точку лететь к следующей остановке, чтобы не задеть деревья
const FLIGHT = [
  { eye: [112, 40, 208], look: [113, 51, 70], fov: 43, sky: "sunset", title: 1, focus: [118, 40, 116], size: 105, m: { eye: [86, 36, 226], look: [118, 50, 60], fov: 58, via: { eye: [101, 38, 176], look: [90, 42, 80] } } },
  { eye: [77, 34.6, 119], look: [55, 36.5, 95], fov: 46, sky: "dusk", focus: [60, 34, 100], size: 46, shift: [.30, -.06], via: { eye: [66, 74, 138], look: [50, 44, 84] }, m: { eye: [82, 36, 130], look: [55, 33, 94], fov: 60, shift: [0, .25] } },
  { eye: [22, 50, 112], look: [37, 64, 70], fov: 46, sky: "night", focus: [36, 50, 88], size: 60, shift: [.14, 0], m: { eye: [24, 50, 116], look: [37, 62, 70], fov: 62, shift: [0, .2] } },
  { eye: [116, 78, 158], look: [154, 77, 56], fov: 48, sky: "dawn", focus: [150, 60, 70], size: 95, clouds: 1, shift: [0, -.22], m: { eye: [126, 78, 162], look: [166, 78, 60], fov: 64, shift: [0, -.12] } },
  { eye: [90, 34.5, 194], look: [81, 36.5, 164], fov: 42, sky: "gate", focus: [84, 34, 166], size: 40, shift: [.34, 0], m: { eye: [86, 36, 200], look: [82, 36, 165], fov: 58, shift: [0, .3] } },
];
const SCENES = {
  mods: { eye: [77, 34.6, 119], look: [55, 36.5, 95], fov: 46, sky: "dusk", focus: [60, 34, 100], size: 46, shift: [-.50, 0] },          // костёр
  settings: { eye: [22, 50, 112], look: [37, 62, 70], fov: 48, sky: "night", focus: [36, 50, 88], size: 55, shift: [-.46, 0] },          // вышка
  news: { eye: [122, 76, 142], look: [166, 78, 58], fov: 48, sky: "dawn", focus: [150, 60, 70], size: 95, clouds: 1, shift: [-.44, 0] }, // над облаками
  join: { eye: [95, 35, 192], look: [81, 36, 163], fov: 40, sky: "gate", focus: [84, 34, 166], size: 40, shift: [-.48, .1] },            // портал
  build: { eye: [150, 62, 118], look: [174, 66, 62], fov: 50, sky: "dawn", focus: [170, 55, 80], size: 70, shift: [-.46, .05] },          // ракета: раздел «Сборка»
  create: { eye: [150, 62, 118], look: [181, 62, 86], fov: 50, sky: "dawn", focus: [170, 55, 90], size: 70, shift: [.3, .05] },          // мельница: старая сборка
};

// ---------- Шейдеры ----------
const COMMON = `#version 300 es
precision highp float; precision highp sampler2DArray; precision highp sampler2DShadow;
uniform vec3 uEye, uSunDir, uSun, uZen, uHor, uGlow, uAmb, uLow; uniform float uFog, uTime, uLamp, uStar;
float h1(vec2 v) { return fract(sin(dot(v, vec2(127.1, 311.7))) * 43758.5453); }
uniform sampler2D uNoise; float vn(vec2 v) { return textureLod(uNoise, v / 64., 0.).r; }      // готовый шум: считать его на каждый пиксель слишком дорого
vec3 air(vec3 d) {                                            // цвет неба в направлении d
  float y = max(d.y, 0.), s = max(dot(d, uSunDir), 0.);
  float side = max(0., .5 + .5 * dot(normalize(d.xz + 1e-4), normalize(uSunDir.xz + 1e-4)));
  vec3 low = mix(uHor * .46 + uZen * .55, uHor * 1.15, pow(side, 1.5));
  vec3 c = mix(low, uZen, 1. - exp(-y * mix(6.5, 3.6, side)));
  return c + uGlow * (pow(s, 4.) * .16 + pow(s, 24.) * .38 + pow(s, 160.) * .8) * exp(-y * 1.2);
}
float haze(vec3 v, float dist) {                              // сколько дымки между глазом и точкой, у воды гуще
  float b = .030, dy = v.y; float k = abs(dy) < .004 ? dist : (1. - exp(-dist * dy * b)) / (dy * b);
  return 1. - exp(-uFog * exp(-(uEye.y - ${SEA.toFixed(1)}) * b) * k);
}
vec3 fogged(vec3 c, vec3 p) { vec3 v = p - uEye; float d = length(v); v /= d; return mix(c, air(normalize(vec3(v.x, max(v.y, .012), v.z))), haze(v, max(d - 14., 0.))); }
`;
const WORLD_VS = COMMON + `
layout(location=0) in vec3 aPos; layout(location=1) in vec2 aUV; layout(location=2) in vec2 aKind; layout(location=3) in vec4 aLight; layout(location=4) in float aTint;
uniform mat4 uM, uModel; uniform float uWind;
out vec3 vPos, vUV; out vec4 vLight, vFog; flat out int vFlag; out float vTint; invariant gl_Position;
void main() {
  vec3 p = (uModel * vec4(aPos / 32. - 4., 1.)).xyz;
  int f = int(aKind.y + .5);
  if ((f & 8) != 0 && (f & 64) == 0) {                         // листва и трава качаются
    float a = uTime * 1.3 + p.x * .35 + p.z * .28, g = .5 + .5 * sin(uTime * .37 + p.x * .05);
    p += vec3(sin(a) + .5 * sin(a * 2.3 + p.y), .35 * sin(a * 1.7 + p.z), cos(a * .9 + p.y * .4)) * ((f & 32) != 0 ? .045 : .075) * (.5 + g);
  }
  vPos = p; vUV = vec3(aUV / 8. / 16., aKind.x); vLight = aLight; vFlag = f; vTint = aTint;
#ifndef LITE
  vec3 v = p - uEye; float d = length(v); v /= d; vFog = vec4(air(normalize(vec3(v.x, max(v.y, .012), v.z))), haze(v, max(d - 14., 0.)));      // дымка по вершинам: блоки мелкие, разницы не видно
#endif
  gl_Position = uM * vec4(p, 1.);
}`;
const LITE = WORLD_VS.replace("#version 300 es", "#version 300 es\n#define LITE");
const SHADOW_FN = `
uniform sampler2DShadow uShadow; uniform mat4 uSM; uniform float uSoft;
float shade(vec3 p, vec3 n) {
  vec4 q = uSM * vec4(p + n * .11 + uSunDir * .05, 1.); vec3 s = q.xyz * .5 + .5;
  if (s.x < 0. || s.y < 0. || s.x > 1. || s.y > 1. || s.z > 1.) return 1.;
  float a = h1(gl_FragCoord.xy) * 6.28, sum = 0.; vec2 r = vec2(cos(a), sin(a)) * uSoft;
  sum += texture(uShadow, vec3(s.xy + r, s.z)); sum += texture(uShadow, vec3(s.xy - r, s.z));
  sum += texture(uShadow, vec3(s.xy + vec2(-r.y, r.x) * .55, s.z)); sum += texture(uShadow, vec3(s.xy + vec2(r.y, -r.x) * .55, s.z));
  vec2 e = abs(s.xy - .5) * 2.; return mix(sum * .25, 1., smoothstep(.88, 1., max(e.x, e.y)));
}`;
const WORLD_FS = COMMON + SHADOW_FN + `
in vec3 vPos, vUV; in vec4 vLight, vFog; flat in int vFlag; in float vTint;
uniform sampler2DArray uTex; uniform float uClip, uFlat, uSolid;
out vec4 o;
const vec3 NS[7] = vec3[7](vec3(0,1,0), vec3(0,-1,0), vec3(1,0,0), vec3(-1,0,0), vec3(0,0,1), vec3(0,0,-1), vec3(0,1,0));
void main() {
  if (uClip > .5 && vPos.y < ${(SEA - .05).toFixed(2)}) discard;
  vec3 uv = vUV; float layer = floor(uv.z + .5);
  bool glows = (vFlag & 16) != 0, leaf = (vFlag & 32) != 0, fire = layer == T_FIRE, gate = layer == T_GATE;
  if (gate) uv.xy += vec2(sin(uTime * .4 + vPos.y * .7) * .12, uTime * .16);
  if (fire) { uv.z += mod(floor(uTime * 9.), 3.); }
  vec4 t = texture(uTex, uv, -.35);
  if (uSolid < .5 && t.a < .45) discard;                       // дырки в листве уже вырезаны проходом глубины
  vec3 c = pow(t.rgb, vec3(2.2)), n = NS[vFlag & 7], v = normalize(vPos - uEye);
  if (layer < 1.5 || leaf) c *= mix(vec3(.80, .92, .74), vec3(1.22, 1.08, .92), vTint);     // у зелени свой оттенок в каждом месте
  vec4 vL = clamp(vLight, 0., 1.);                               // на краях сглаживания свет может уйти ниже нуля
  float sky = vL.x, sh = uSun.r + uSun.b > .02 ? shade(vPos, n) : 0., nl = dot(n, uSunDir);
  float lit = leaf || (vFlag & 7) == 6 ? .42 + .4 * max(nl, 0.) : max(nl, 0.);
  sh *= smoothstep(.02, .16, sky);
  vec3 day = uSun * lit * sh;
  if (leaf || (vFlag & 8) != 0) day += uSun * sh * pow(max(dot(v, uSunDir), 0.), 3.) * .75 * vec3(1., 1., .6);   // свет насквозь через листья
  vec3 amb = mix(uLow, uAmb, n.y * .5 + .5) * pow(sky, 1.25) * 1.35;
  float flick = 1. + .10 * sin(uTime * 11.) * sin(uTime * 7.3) + .06 * sin(uTime * 23.);
  vec3 lamps = vec3(1., .47, .15) * vL.y * vL.y * 6.2 * uLamp + vec3(1., .36, .08) * vL.z * vL.z * 10. * flick + vec3(.40, .16, 1.) * vL.w * vL.w * 5.5 * (1. + .12 * sin(uTime * 1.7));
  vec3 col = c * (day + amb + lamps);
  if (glows) col = c * (gate ? 4.2 : fire ? 7. : mix(1.1, 5.2, uLamp)) * (fire ? flick : 1.);
  o = vec4(mix(col, vFog.rgb, vFog.a), 1.);
}`;
const DEPTH_FS = `#version 300 es
precision highp float; precision highp sampler2DArray;
in vec3 vPos, vUV; in vec4 vLight, vFog; flat in int vFlag; in float vTint; uniform sampler2DArray uTex;
void main() { if (texture(uTex, vUV).a < .45 || (vFlag & 16) != 0) discard; }`;
// Проход глубины: решает, какой блок виден в каждом пикселе, чтобы дорогой свет считать один раз
const PRE_FS = `#version 300 es
precision highp float; precision highp sampler2DArray;
in vec3 vPos, vUV; in vec4 vLight, vFog; flat in int vFlag; in float vTint; uniform sampler2DArray uTex; uniform float uFlat; out vec4 o;
void main() { float t = texture(uTex, vUV, -.35).a, a = uFlat > .5 ? step(.45, t) : clamp((t - .5) / max(fwidth(t), .0001) + .5, 0., 1.); if (a < .05) discard; o = vec4(0., 0., 0., a); }`;
const FULL_VS = `#version 300 es
out vec2 q; void main() { q = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.); gl_Position = vec4(q, 1., 1.); }`;
const SKY_FS = COMMON + `
in vec2 q; out vec4 o; uniform vec3 uF, uR, uU; uniform vec2 uK, uShift; uniform float uFlip;
void main() {
  vec2 s = (q - uShift) * uK; vec3 d = normalize(uF + uR * s.x + uU * s.y); if (uFlip > .5) d.y = abs(d.y);
  vec3 c = air(d);
  // квадратное солнце или луна
  vec3 a = normalize(cross(uSunDir, vec3(0, 1, 0))), b = cross(a, uSunDir); float w = dot(d, uSunDir);
  if (w > .9) { vec2 m = vec2(dot(d, a), dot(d, b)) / w; float r = max(abs(m.x), abs(m.y)); float disc = 1. - smoothstep(.030, .032, r); float moon = step(uSun.r, uSun.b);
    vec2 px = floor(m * 130.); c += disc * mix(uSun * 3.2, vec3(1.5, 1.9, 2.5) * (.62 + .38 * step(.35, h1(px))), moon); }
  // звёзды: редкие квадратики, часть мерцает
  if (uStar > .01 && d.y > 0.) { vec2 g = vec2(atan(d.z, d.x) * 95. , asin(d.y) * 95.); vec2 i = floor(g), f = abs(fract(g) - .5); float r = h1(i), z = .07 + .11 * h1(i + 7.);
    c += step(max(f.x * cos(d.y * 1.4), f.y), z) * step(.965, r) * uStar * smoothstep(.02, .3, d.y) * (.35 + .65 * abs(sin(uTime * .8 + r * 99.))) * mix(vec3(1.1, .9, .75), vec3(.75, .9, 1.25), h1(i + 3.)) * 1.3;
    float river = vn(g * .035 + 4.) * vn(vec2(d.x + d.z, d.y) * 5.); c += river * uStar * vec3(.035, .05, .09); }
  o = vec4(c, 1.);
}`;
const CLOUD_VS = COMMON + `
layout(location=0) in vec3 aBox; layout(location=1) in vec3 aAt; layout(location=2) in vec3 aSize;
uniform mat4 uM; uniform vec4 uDrift; out vec3 vPos, vN; out vec4 vFog; out float vUp, vIn;
void main() {
  int f = gl_VertexID / 6; vec3 n = f == 0 ? vec3(0,1,0) : f == 1 ? vec3(0,-1,0) : f == 2 ? vec3(1,0,0) : f == 3 ? vec3(-1,0,0) : f == 4 ? vec3(0,0,1) : vec3(0,0,-1);
  vec3 at = aAt; at.x = mod(at.x + uDrift.x + 520., 1040.) - 520. + 104.; float far = length(at.xz - vec2(104.)) / 520.;
  float grow = uDrift.w * smoothstep(1., .82, far);
  vec3 p = at + vec3(0, uDrift.y, 0) + (aBox - vec3(.5, 0., .5)) * aSize * vec3(grow, max(grow, .001), grow);
  vPos = p; vN = n; vUp = aBox.y * aSize.y / uDrift.z; vIn = grow; vec3 v = p - uEye; float d = length(v); v /= d; vFog = vec4(air(normalize(vec3(v.x, max(v.y, .015), v.z))), clamp(1. - exp(-d * .0030), 0., .97)); gl_Position = uM * vec4(p, 1.); if (grow < .01) gl_Position = vec4(2., 2., 2., 1.);
}`;
const CLOUD_FS = COMMON + `
in vec3 vPos, vN; in vec4 vFog; in float vUp, vIn; out vec4 o; uniform float uDim;
void main() {
  vec3 v = normalize(vPos - uEye); float s = max(dot(v, uSunDir), 0.), up = clamp(vUp, 0., 1.);
  float l = max(dot(vN, uSunDir), 0.) * .8 + .12;
  vec3 c = uSun * (l * .24 * (.35 + .65 * up) + pow(s, 6.) * .30 * (1. - up * .4)) + mix(uLow * .8 + uAmb * .55 + uHor * .08, uAmb * 1.35 + uHor * .16, clamp(vN.y * .30 + .05 + up * .75, 0., 1.));
  o = vec4(mix(c * uDim, vFog.rgb, vFog.a), 1.);
}`;
const TITLE_VS = `#version 300 es
layout(location=0) in vec3 aPos; layout(location=1) in float aSide; uniform mat4 uM; out float vSide, vY; out vec3 vPos;
void main() { vSide = aSide; vPos = aPos; vY = aPos.y; gl_Position = uM * vec4(aPos, 1.); }`;
const TITLE_FS = COMMON + `
in float vSide, vY; in vec3 vPos; out vec4 o; uniform float uShow;
void main() {
  vec3 v = normalize(vPos - uEye), a = air(v);
  vec3 c = vSide > .5 ? a * .55 + uSun * .02 : vec3(1.32, 1.17, .98) + uSun * .05;
  o = vec4(mix(a, c, uShow), 1.);
}`;
const WATER_VS = COMMON + `
layout(location=0) in vec2 aXZ; uniform mat4 uM; out vec3 vPos; void main() { vPos = vec3(aXZ.x, ${SEA.toFixed(3)}, aXZ.y); gl_Position = uM * vec4(vPos, 1.); }`;
const DEPTH_FN = `
uniform vec2 uNF; float eyeZ(float d) { return 2. * uNF.x * uNF.y / (uNF.y + uNF.x - (d * 2. - 1.) * (uNF.y - uNF.x)); }`;
const WATER_FS = COMMON + SHADOW_FN + DEPTH_FN + `
in vec3 vPos; out vec4 o; uniform sampler2D uRefl, uScene, uDepth; uniform vec2 uRes; uniform vec3 uF; uniform float uMirror;
vec2 wave(vec2 p, float t) { vec2 e = vec2(.35, 0.);
  #define W(q) (vn((q) * .23 + vec2(t * .22, t * .13)) * 1.1 + vn((q) * .61 - vec2(t * .31, -t * .24)) * .5 + vn((q) * 1.7 + vec2(-t * .5, t * .6)) * .18)
  float c = W(p); return vec2(W(p + e.xy) - c, W(p + e.yx) - c) / e.x; }
void main() {
  vec3 v = vPos - uEye; float dist = length(v); v /= dist; vec2 at = gl_FragCoord.xy / uRes;
  vec2 w = wave(vPos.xz, uTime) * mix(1., .25, smoothstep(60., 260., dist));
  vec3 n = normalize(vec3(-w.x * .42, 1., -w.y * .42));
  float here = dot(v * dist, uF), bed = eyeZ(texture(uDepth, at).r) - here;
  vec2 off = w * vec2(.030, .035) * clamp(bed * .5, 0., 1.) / (1. + dist * .012);
  float bed2 = eyeZ(texture(uDepth, at + off).r) - here; if (bed2 < 0.) { off = vec2(0.); bed2 = bed; }
  vec3 under = texture(uScene, at + off).rgb; float deep = max(bed2, 0.);
  vec3 body = (uAmb * vec3(.10, .30, .34) + uSun * vec3(.004, .020, .020) + uHor * vec3(.02, .06, .07)) * .8;
  under = mix(body, under * exp(-deep * vec3(.42, .17, .13)), exp(-deep * .16));
  vec3 r = reflect(v, n); r.y = abs(r.y);
  vec3 mir = uMirror > .5 ? texture(uRefl, clamp(at + vec2(w.x * .030, w.y * .045 - .002), .002, .998)).rgb : air(r);
  float fr = .03 + .97 * pow(1. - clamp(dot(-v, n), 0., 1.), 5.); fr = clamp(fr * .92, 0., .92);
  vec3 c = mix(under, mir, fr);
  float sh = shade(vPos, vec3(0, 1, 0));
  c += uSun * sh * pow(max(dot(r, uSunDir), 0.), 240.) * 3.2 * smoothstep(400., 60., dist);                        // солнечная дорожка
  vec2 px = floor(vPos.xz * 16.) / 16.; float edge = vn(px * 1.6 + uTime * vec2(.3, .2)) * .75 + .25 * vn(px * 5.), foam = smoothstep(.0, .16, edge - bed * .75) * step(.001, bed) ;
  float fall = smoothstep(9., 1., length(vPos.xz - vec2(${(WORLD.fall[0] + .5).toFixed(1)}, ${(WORLD.fall[1] + 1.5).toFixed(1)}))); foam = max(foam, smoothstep(.55, .75, vn(px * 1.4 - vec2(0, uTime * 1.6)) * .6 + fall * .75) * step(.02, fall));
  c = mix(c, (uAmb * 1.5 + uSun * sh * .22 + uHor * .2) * .8, foam * .75);
  o = vec4(fogged(c, vPos), 1.);
}`;
const FALL_VS = COMMON + `
uniform mat4 uM; out vec2 vUV; out vec3 vPos;
void main() { int i = gl_VertexID / 6, k = gl_VertexID % 6; vec2 c = vec2(k == 1 || k == 2 || k == 4 ? 1. : 0., k == 2 || k == 4 || k == 5 ? 1. : 0.);
  float row = (float(i) + c.y) / 24., y = mix(${(WORLD.fall[2] + .2).toFixed(1)}, ${SEA.toFixed(2)}, row), side = c.x * 2. - 1.;
  vec3 p = vec3(${(WORLD.fall[0] + .5).toFixed(1)} + side * (3.1 + row * .9), y, ${WORLD.fall[1].toFixed(1)} + .25 + 1.7 * pow(row, .55) + .2 * (1. - side * side));
  vUV = vec2(p.x, y); vPos = p; gl_Position = uM * vec4(p, 1.); }`;
const FALL_FS = COMMON + `
in vec2 vUV; in vec3 vPos; out vec4 o;
void main() { vec2 p = vec2(floor(vUV.x * 8.) / 8., vUV.y); float drop = ${(WORLD.fall[2] + .2).toFixed(1)} - vUV.y, t = sqrt(max(drop, 0.)) * 5. - uTime * 9.; float y = floor(t * 2.) / 2.;
  float s = vn(vec2(p.x * 2.6, y * .55)) * .6 + vn(vec2(p.x * 6., y * .9 + 9.)) * .4, rim = smoothstep(3.9, 2.6, abs(vUV.x - ${(WORLD.fall[0] + .5).toFixed(1)}) + s * .8);
  vec3 c = mix(uAmb * vec3(.55, .95, 1.05), uAmb * 2.1 + uSun * .20 + uHor * .3, smoothstep(.36, .74, s + drop * .006));
  o = vec4(fogged(c, vPos), rim * (.72 + .28 * s)); }`;
// Частицы: каждая знает свой номер, место считает сама. Виды: 0 светлячки, 1 искры, 2 лепестки, 3 пылинки, 4 блуждающие огни, 5 дым, 6 птицы, 7 брызги
const DUST_VS = COMMON + `
uniform mat4 uM; uniform vec3 uR, uU; uniform int uKind; uniform vec3 uAt; uniform float uSpan, uPower;
out vec2 vC; out vec4 vCol; flat out int vKind; out float vDist;
float r(float n) { return fract(sin(n * 91.17 + float(uKind) * 17.3) * 43758.5453); }
void main() {
  int k = gl_VertexID; vec2 c = vec2(k == 1 || k == 2 || k == 4 ? 1. : -1., k == 2 || k == 4 || k == 5 ? 1. : -1.);
  float i = float(gl_InstanceID), a = r(i), b = r(i + 311.), d = r(i + 733.), t = uTime, s = .1; vec3 p = uAt; vec4 col = vec4(1.);
  if (uKind == 0) { p += (vec3(a, b * .22, d) - vec3(.5, .02, .5)) * uSpan; p += vec3(sin(t * .5 + a * 40.), sin(t * .8 + b * 40.) * .5, cos(t * .43 + d * 40.)) * 1.6; float on = smoothstep(.2, 1., sin(t * (.9 + a) + b * 60.)); s = .055 + .05 * on; col = vec4(vec3(1., .82, .28) * 3.6, on); }
  else if (uKind == 1) { float u = fract(t * (.16 + a * .16) + b); p += vec3((d - .5) * .7 + sin(t * 2. + a * 30.) * u * 1.3, u * (5. + a * 5.), (fract(d * 7.) - .5) * .7 + cos(t * 1.7 + b * 30.) * u * 1.3); s = .06 * (1. - u * .6); col = vec4(mix(vec3(7., 3., .7), vec3(3.5, .7, .12), u), 1. - u * u); }
  else if (uKind == 2) { float u = fract(t * (.035 + a * .03) + b); p += vec3((d - .5) * uSpan + t * 0. + u * 9. + sin(t * .9 + a * 30.) * 1.1, 15. * (1. - u), (a - .5) * uSpan + cos(t * .7 + b * 30.) * 1.1 + u * 4.); float q = t * (2. + a * 2.) + b * 30.; c *= vec2(1., .35 + .65 * abs(sin(q))); s = .13; col = vec4(vec3(1., .52, .68) * (uAmb * 1.7 + uSun * .22 + uLamp * .25), smoothstep(0., .08, u) * smoothstep(1., .92, u)); }
  else if (uKind == 3) { p += fract(vec3(a, b, d) + vec3(t * .006, sin(t * .11 + a * 9.) * .02, t * .004)) * uSpan - uSpan * .5; s = .022 + .03 * d; col = vec4(uSun * .55 + uAmb, .5 * (.4 + .6 * sin(t + a * 50.))); }
  else if (uKind == 4) { float n = floor(i / 46.), m = mod(i, 46.) / 46.; float g = t * .32 + n * .8976 - m * .75; float R = uSpan * (.55 + .45 * sin(n * 5.1));
    p += vec3(cos(g) * R + sin(g * 2.3 + n) * 2.2, 1.6 + n * .55 + sin(g * 1.7 + n) * 1.7 + m * .6, sin(g * 1.13) * R + cos(g * 1.9) * 2.); s = mix(.20, .02, pow(m, .7)); vec3 hue = clamp(abs(fract(n / 7. + vec3(0., .667, .333)) * 6. - 3.) - 1., 0., 1.); hue = mix(hue, hue * hue, .4) + .06;      // семь душ, семь цветов радуги
    col = vec4(mix(hue * 3.6 + .12, hue * 1.5, sqrt(m)), pow(1. - m, 1.4)); }
  else if (uKind == 5) { float u = fract(t * .055 + a); p += vec3(u * u * 7. + sin(u * 7. + b * 9.) * .5, u * 9., u * 2. + (d - .5) * .6); s = .28 + u * 1.25; col = vec4((uAmb * 1.1 + uSun * .10 + uHor * .3), smoothstep(0., .1, u) * pow(1. - u, 1.6) * .30); }
  else if (uKind == 6) { float g = t * (.10 + a * .03) + a * 1.2 + floor(i / 7.) * 2.6; p += vec3(cos(g) * (34. + b * 12.), 6. * d + sin(t * .4 + a * 9.) * 2., sin(g) * (26. + d * 10.)); s = .75; float flap = sin(t * 7. + a * 30.); c.y = c.y * .16 + abs(c.x) * flap * .55; col = vec4(uAmb * .16, 1.); }
  else { float u = fract(t * (.35 + a * .3) + b); p += vec3((d - .5) * 8., u * (1. - u) * 9. * a, 1. + u * 4. * (a - .1)); s = .10 + u * .32; col = vec4(uAmb * 1.7 + uSun * .14, (1. - u) * .42); }
  vec3 w = p + (uR * c.x + uU * c.y) * s; if (uKind == 4 || uKind == 0) w = p + (uR * c.x + uU * c.y) * s * 3.;
  vC = c; vCol = vec4(col.rgb, col.a * uPower); vKind = uKind; vDist = length(p - uEye); gl_Position = uM * vec4(w, 1.);
}`;
const DUST_FS = COMMON + `
in vec2 vC; in vec4 vCol; flat in int vKind; in float vDist; out vec4 o;
void main() { float a = vCol.a; if (vKind == 0 || vKind == 4) { float q = max(abs(vC.x), abs(vC.y)); a *= exp(-dot(vC, vC) * 3.2) * .55 + step(q, .30) * .9; }
  if (vKind == 5 || vKind == 7) { a *= smoothstep(1., .75, max(abs(vC.x), abs(vC.y))); }
  if (vKind == 6) a = 1.; a *= exp(-vDist * .004); if (a < .004) discard; o = vec4(vCol.rgb, a); }`;
const BEAM_VS = COMMON + `
uniform mat4 uM; uniform vec3 uAt; uniform float uAngle; out float vL, vE;
void main() { int s = gl_VertexID / 6, k = gl_VertexID % 6; vec2 c = vec2(k == 1 || k == 2 || k == 4 ? 1. : 0., k == 2 || k == 4 || k == 5 ? 1. : 0.);
  float a = uAngle + (s >= 1 ? 3.14159 : 0.); vec3 d = vec3(cos(a), -.03, sin(a)); vec3 p = uAt + d * c.y * 150.; vec3 side = normalize(cross(d, normalize(p - uEye + .001)));
  p += side * (c.x * 2. - 1.) * (.5 + c.y * 9.); vL = c.y; vE = c.x * 2. - 1.; gl_Position = uM * vec4(p, 1.); }`;
const BEAM_FS = COMMON + `
in float vL, vE; out vec4 o; void main() { o = vec4(vec3(1.7, 1.25, .62) * pow(1. - vL, 1.8) * exp(-vE * vE * 5.) * (.32 * uLamp * clamp(uStar + .15, 0., 1.)), 1.); }`;
const RAYS_FS = COMMON + DEPTH_FN + `
in vec2 q; out vec4 o; uniform sampler2D uDepth; uniform sampler2DShadow uShadow; uniform mat4 uSM; uniform vec3 uF, uR, uU; uniform vec2 uK, uShift;
void main() {
  vec2 s = (q - uShift) * uK; vec3 ray = uF + uR * s.x + uU * s.y; float len = length(ray), z = min(eyeZ(texture(uDepth, q * .5 + .5).r) * len, 170.); ray /= len;
  float step_ = z / 22., t = step_ * h1(gl_FragCoord.xy + fract(uTime) * 61.), sum = 0.;
  for (int i = 0; i < 22; i++) { vec3 p = uEye + ray * t; vec3 m = (uSM * vec4(p, 1.)).xyz * .5 + .5;
    float l = m.x < 0. || m.y < 0. || m.x > 1. || m.y > 1. ? 1. : texture(uShadow, m); sum += l * exp(-max(p.y - 24., 0.) * .022) * step_; t += step_; }
  float g = .62, c = dot(ray, uSunDir), ph = (1. - g * g) / pow(1. + g * g - 2. * g * c, 1.5) * .08; o = vec4(uSun * sum * ph * .0023, 1.);
}`;
const BLUR_FS = `#version 300 es
precision highp float; in vec2 q; out vec4 o; uniform sampler2D uA; uniform vec2 uD;
void main() { vec2 c = q * .5 + .5; vec3 s = texture(uA, c).rgb * .27; for (int i = 1; i < 4; i++) { float w = i == 1 ? .22 : i == 2 ? .10 : .045; s += (texture(uA, c + uD * float(i) * 1.4).rgb + texture(uA, c - uD * float(i) * 1.4).rgb) * w; } o = vec4(s, 1.); }`;
const DOWN_FS = `#version 300 es
precision highp float; in vec2 q; out vec4 o; uniform sampler2D uA; uniform vec2 uD; uniform float uCut;
void main() { vec2 c = q * .5 + .5; vec3 s = texture(uA, c).rgb * 4.; for (int i = 0; i < 4; i++) s += texture(uA, c + uD * vec2(i < 2 ? -1. : 1., i % 2 == 0 ? -1. : 1.)).rgb; s /= 8.;
  if (uCut > 0.) { float m = max(s.r, max(s.g, s.b)); s *= smoothstep(uCut, uCut * 3., m); s = min(s, vec3(9.)); } o = vec4(s, 1.); }`;
const UP_FS = `#version 300 es
precision highp float; in vec2 q; out vec4 o; uniform sampler2D uA; uniform vec2 uD;
void main() { vec2 c = q * .5 + .5; vec3 s = vec3(0.); for (int i = 0; i < 4; i++) { vec2 d = vec2(i < 2 ? -1. : 1., i % 2 == 0 ? -1. : 1.); s += texture(uA, c + uD * d).rgb * 2. + texture(uA, c + uD * 2. * vec2(d.x * float(i % 3 == 0), d.y * float(i % 3 != 0))).rgb; } o = vec4(s / 12., 1.); }`;
const FINAL_FS = `#version 300 es
precision highp float; in vec2 q; out vec4 o; uniform sampler2D uA, uBloom, uRays; uniform float uEx, uTime, uRayOn, uFade, uAA, uShade, uTall; uniform vec2 uRes; uniform vec3 uTint;
vec3 aces(vec3 x) { x *= .62; return clamp((x * (2.51 * x + .03)) / (x * (2.43 * x + .59) + .14), 0., 1.); }
float h1(vec2 v) { return fract(sin(dot(v, vec2(127.1, 311.7))) * 43758.5453); }
void main() { vec2 c = q * .5 + .5; vec3 s = texture(uA, c).rgb;
  if (uAA > .5) {                                                // дешёвое сглаживание лесенок, когда настоящее не по карману
    vec2 e = 1. / uRes; const vec3 L = vec3(.3, .59, .11);
    #define LU(p) (dot(texture(uA, p).rgb, L) / (1. + dot(texture(uA, p).rgb, L)))
    float m = dot(s, L) / (1. + dot(s, L)), nw = LU(c + e * vec2(-1, -1)), ne = LU(c + e * vec2(1, -1)), sw = LU(c + e * vec2(-1, 1)), se = LU(c + e * vec2(1, 1)), lo = min(m, min(min(nw, ne), min(sw, se))), hi = max(m, max(max(nw, ne), max(sw, se)));
    if (hi - lo > max(.03, hi * .10)) { vec2 d = vec2(-((nw + ne) - (sw + se)), (nw + sw) - (ne + se)); d = clamp(d / (min(abs(d.x), abs(d.y)) + max((nw + ne + sw + se) * .03, .004)), -6., 6.) * e; vec3 a = .5 * (texture(uA, c + d * -.1667).rgb + texture(uA, c + d * .1667).rgb), b = a * .5 + .25 * (texture(uA, c - d * .5).rgb + texture(uA, c + d * .5).rgb); float lb = dot(b, L) / (1. + dot(b, L)); s = lb < lo || lb > hi ? a : b; }
  }
  s += texture(uRays, c).rgb * uRayOn; s = mix(s, texture(uBloom, c).rgb, .13) + texture(uBloom, c).rgb * .05;
  // Тень под подписью и под меню. Тут, а не в стилях: так картинка темнеет, а не мутнеет
  float under = uTall > .5 ? smoothstep(.60, .08, c.y) : smoothstep(1.15, .10, length(vec2(c.x * 1.05, c.y * .92))), roof = smoothstep(.80, 1.02, c.y);
  s *= mix(vec3(1.), vec3(.17, .13, .20), under * uShade * (uTall > .5 ? .92 : .80)) * mix(vec3(1.), vec3(.42, .38, .52), roof);
  s *= uEx * (1. - .20 * dot(q * vec2(.75, .85), q * vec2(.75, .85))); s = aces(s); s = pow(s, vec3(1. / 2.2));
  s = mix(vec3(dot(s, vec3(.3, .59, .11))), s, 1.10); s += (h1(gl_FragCoord.xy + fract(uTime) * 91.) - .5) / 150.; o = vec4(mix(s, uTint, uFade), 1.); }`;

// ---------- Матрицы ----------
const mul = (a, b) => { const m = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) m[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return m; };
const viewM = (e, F, R, U) => [R[0], U[0], -F[0], 0, R[1], U[1], -F[1], 0, R[2], U[2], -F[2], 0, -dot(R, e), -dot(U, e), dot(F, e), 1];
const NEAR = .3, FAR = 1100;
const camera = (eye, look, fov, shift, aspect) => {
  const F = norm(look.map((c, i) => c - eye[i])), R = norm(cross(F, [0, 1, 0])), U = cross(R, F), f = 1 / Math.tan(fov * Math.PI / 360);
  const P = [f / aspect, 0, 0, 0, 0, f, 0, 0, -shift[0], -shift[1], (FAR + NEAR) / (NEAR - FAR), -1, 0, 0, 2 * FAR * NEAR / (NEAR - FAR), 0];
  return { eye, F, R, U, M: mul(P, viewM(eye, F, R, U)), K: [aspect / f, 1 / f], shift };
};
const I = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

let api = { ready: false, hour: "sunset", cap: 60, onSlow() {}, path() {}, scene() {}, pause() {}, shade() {}, dive() {}, stop() {} };
const start = async (canvas, { onProgress = () => {} } = {}) => {
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "high-performance" });
  if (!gl) return false;
  const HDR = gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"); gl.getExtension("OES_texture_float_linear");
  if (!HDR) return false;
  const phone = false, calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ---------- Загрузка ----------
  const [image, packed] = await Promise.all([(async () => { const i = new Image(); i.src = "world/tiles.png"; await i.decode(); return i; })(), fetch("world/world.bin").then((r) => { if (!r.ok) throw Error("нет world.bin"); return r.arrayBuffer(); })]);
  const cols = new Uint8Array(await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  const n = cols.length / 16, verts = new Uint8Array(cols.length);
  for (let c = 0; c < 16; c++) { let last = 0; for (let i = 0; i < n; i++) { let v = cols[c * n + i]; if (c < 10) v = last = (v + last) & 255; verts[i * 16 + c] = v; } }

  // ---------- Программы ----------
  const layer = (name) => TILES.indexOf(name).toFixed(1);
  const make = (vs, fs) => {
    const p = gl.createProgram();
    for (const [k, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) { const h = gl.createShader(k); gl.shaderSource(h, s.replaceAll("T_FIRE", layer("flame0")).replaceAll("T_GATE", layer("portal"))); gl.compileShader(h); gl.attachShader(p, h); }
    gl.linkProgram(p); return p;
  };
  const list = { world: [WORLD_VS, WORLD_FS], depth: [LITE, DEPTH_FS], pre: [LITE, PRE_FS], sky: [FULL_VS, SKY_FS], cloud: [CLOUD_VS, CLOUD_FS], title: [TITLE_VS, TITLE_FS], water: [WATER_VS, WATER_FS], fall: [FALL_VS, FALL_FS], dust: [DUST_VS, DUST_FS], beam: [BEAM_VS, BEAM_FS], rays: [FULL_VS, RAYS_FS], blur: [FULL_VS, BLUR_FS], down: [FULL_VS, DOWN_FS], up: [FULL_VS, UP_FS], final: [FULL_VS, FINAL_FS] };
  const P = {};
  for (const [k, [v, f]] of Object.entries(list)) P[k] = { p: make(v, f), u: {} };
  await new Promise((r) => setTimeout(r));
  for (const [k, o] of Object.entries(P)) {
    if (!gl.getProgramParameter(o.p, gl.LINK_STATUS)) throw Error(k + ": " + gl.getAttachedShaders(o.p).map((s) => gl.getShaderInfoLog(s)).join(" ") + gl.getProgramInfoLog(o.p));
    for (let i = 0; i < gl.getProgramParameter(o.p, gl.ACTIVE_UNIFORMS); i++) { const a = gl.getActiveUniform(o.p, i); o.u[a.name] = [gl.getUniformLocation(o.p, a.name), a.type]; }
  }
  let cur;
  const set = (o) => { for (const [k, v] of Object.entries(o)) { const u = cur.u[k]; if (!u) continue; const [l, t] = u;
    if (t === gl.FLOAT) gl.uniform1f(l, v); else if (t === gl.FLOAT_VEC2) gl.uniform2fv(l, v); else if (t === gl.FLOAT_VEC3) gl.uniform3fv(l, v); else if (t === gl.FLOAT_VEC4) gl.uniform4fv(l, v); else if (t === gl.FLOAT_MAT4) gl.uniformMatrix4fv(l, false, v); else gl.uniform1i(l, v); } };
  const use = (name, o = {}) => { cur = P[name]; gl.useProgram(cur.p); set(frame); set(o); };
  let frame = {};

  // ---------- Геометрия ----------
  const vbo = (data, type = gl.ARRAY_BUFFER) => { const b = gl.createBuffer(); gl.bindBuffer(type, b); gl.bufferData(type, data, gl.STATIC_DRAW); return b; };
  const layout16 = () => { gl.vertexAttribPointer(0, 3, gl.UNSIGNED_SHORT, false, 16, 0); gl.vertexAttribPointer(1, 2, gl.UNSIGNED_BYTE, false, 16, 6); gl.vertexAttribPointer(2, 2, gl.UNSIGNED_BYTE, false, 16, 8); gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, 16, 10); gl.vertexAttribPointer(4, 1, gl.UNSIGNED_BYTE, true, 16, 14); for (let i = 0; i < 5; i++) gl.enableVertexAttribArray(i); };
  const quadsIndex = (q) => { const a = new Uint32Array(q * 6); for (let i = 0, j = 0; i < q; i++) { const k = i * 4; a[j++] = k; a[j++] = k + 1; a[j++] = k + 2; a[j++] = k; a[j++] = k + 2; a[j++] = k + 3; } return a; };
  const landVAO = gl.createVertexArray(); gl.bindVertexArray(landVAO); vbo(verts); layout16(); vbo(quadsIndex(n / 4), gl.ELEMENT_ARRAY_BUFFER);
  let off = 0; const chunks = WORLD.chunks.map(([x, z, lo, hi, ...part]) => { const c = { min: [x * WORLD.chunk - 2, lo - 1, z * WORLD.chunk - 2], max: [(x + 1) * WORLD.chunk + 2, hi + 1, (z + 1) * WORLD.chunk + 2], part: part.map((q) => { const p = [off, q * 6]; off += q * 6; return p; }), mid: [(x + .5) * WORLD.chunk, (z + .5) * WORLD.chunk] }; return c; });
  const seen = (M, c) => { for (const s of [[0, 1], [0, -1], [1, 1], [1, -1], [2, -1]]) { const a = [0, 1, 2, 3].map((k) => M[k * 4 + 3] + s[1] * M[k * 4 + s[0]]); if (a[0] * (a[0] > 0 ? c.max[0] : c.min[0]) + a[1] * (a[1] > 0 ? c.max[1] : c.min[1]) + a[2] * (a[2] > 0 ? c.max[2] : c.min[2]) + a[3] < 0) return false; } return true; };
  // Ближние куски рисуем первыми: они закрывают дальние. Трава, цветы и пышность листвы вдали не видны, их пропускаем (fine: до какого расстояния)
  const drawLand = (M, eye, fine, sun) => {
    gl.bindVertexArray(landVAO);
    const list = chunks.filter((c) => seen(M, c)); for (const c of list) c.far = Math.hypot(c.mid[0] - eye[0], c.mid[1] - eye[2]);
    list.sort((a, b) => a.far - b.far);
    for (const c of list) {
      const face = sun ? [sun[1] > 0, sun[1] < 0, sun[0] > 0, sun[0] < 0, sun[2] > 0, sun[2] < 0] : [eye[1] > c.min[1], eye[1] < c.max[1], eye[0] > c.min[0], eye[0] < c.max[0], eye[2] > c.min[2], eye[2] < c.max[2]];
      let a = -1, b = 0;                                          // соседние стопки рисуем одним вызовом
      c.part.forEach(([from, count], i) => { if (!count || !(i === 6 ? c.far < fine : face[i])) return; if (from === b && a >= 0) { b += count; return; } if (a >= 0) gl.drawElements(gl.TRIANGLES, b - a, gl.UNSIGNED_INT, a * 4); a = from; b = from + count; });
      if (a >= 0) gl.drawElements(gl.TRIANGLES, b - a, gl.UNSIGNED_INT, a * 4);
    }
  };
  // крылья мельницы: коробки в том же формате, что и мир
  const rotor = (() => {
    const out = [], face = [[[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]], [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]], [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]], [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]], [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]]];
    const box = (a, b, t) => face.forEach((f, i) => f.forEach((k) => { const p = k.map((v, j) => Math.round(((v ? b : a)[j] + 4 + 20) * 32)), w = i < 2 ? [k[0] * (b[0] - a[0]), k[2] * (b[2] - a[2])] : i < 4 ? [k[2] * (b[2] - a[2]), k[1] * (b[1] - a[1])] : [k[0] * (b[0] - a[0]), k[1] * (b[1] - a[1])]; out.push(p[0] & 255, p[0] >> 8, p[1] & 255, p[1] >> 8, p[2] & 255, p[2] >> 8, Math.min(255, w[0] * 128 % 255), Math.min(255, w[1] * 128 % 255), TILES.indexOf(t), i, 200, 40, 0, 0, 128, 0); }));
    box([-.6, -.6, -.6], [.6, .6, .8], "log");
    for (let k = 1; k < 11; k++) { box([-.2, k - .5, 0], [.2, k + .5, .4], "dark_planks"); box([-.2, -k - .5, 0], [.2, -k + .5, .4], "dark_planks"); box([k - .5, -.2, 0], [k + .5, .2, .4], "dark_planks"); box([-k - .5, -.2, 0], [-k + .5, .2, .4], "dark_planks"); if (k > 1) for (let w = 0; w < 2; w++) { box([.2 + w, k - .5, .15], [1.2 + w, k + .5, .25], "sail"); box([-1.2 - w, -k - .5, .15], [-.2 - w, -k + .5, .25], "sail"); box([k - .5, -1.2 - w, .15], [k + .5, -.2 - w, .25], "sail"); box([-k - .5, .2 + w, .15], [-k + .5, 1.2 + w, .25], "sail"); } }
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao); vbo(new Uint8Array(out)); layout16(); vbo(quadsIndex(out.length / 64), gl.ELEMENT_ARRAY_BUFFER);
    return { vao, n: out.length / 64 * 6 };
  })();
  const rotorM = (t) => { const c = Math.cos(t), s = Math.sin(t), [x, y, z] = WORLD.point.mill; return new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, x - 20 * c + 20 * s, y - 20 * s - 20 * c, z - 20, 1]); };
  // облака: верхние кучевые и нижнее море облаков для карты
  const rnd = (x, z) => { const v = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return v - Math.floor(v); };
  const sn = (x, z) => { const X = Math.floor(x), Z = Math.floor(z), u = smooth(0, 1, x - X), v = smooth(0, 1, z - Z); return mix(mix(rnd(X, Z), rnd(X + 1, Z), u), mix(rnd(X, Z + 1), rnd(X + 1, Z + 1), u), v); };
  const clouds = (cell, test) => {
    const d = []; for (let x = -520; x < 520; x += cell) for (let z = -520; z < 520; z += cell) for (const [y, s, h] of test(x, z)) d.push(x + 104, y, z + 104, s, h, s);
    const cube = []; for (const f of [[[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]], [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]], [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]], [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]], [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]]]) for (const i of [0, 1, 2, 0, 2, 3]) cube.push(...f[i]);
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao); vbo(new Float32Array(cube)); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0); gl.enableVertexAttribArray(0);
    vbo(new Float32Array(d)); for (const [i, o] of [[1, 0], [2, 12]]) { gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 24, o); gl.enableVertexAttribArray(i); gl.vertexAttribDivisor(i, 1); }
    return { vao, n: d.length / 6 };
  };
  const high = clouds(10, (x, z) => { const v = sn(x / 95 + 3, z / 58) * .64 + sn(x / 34, z / 24 + 9) * .36; return v > .60 ? [[150 - (v > .72 ? 3 : 0), 10.02, 5 + Math.floor((v - .6) * 34) * 2.5]] : []; });
  const low = clouds(7, (x, z) => {
    const v = sn(x / 74 + 2, z / 74) * .52 + sn(x / 29 + 5, z / 29) * .33 + sn(x / 12, z / 12 + 7) * .15, d = Math.hypot(x - 14, (z + 54) * 1.05), h = (v - .34) * 92 * (.3 + .7 * smooth(26, 80, d));
    return h > 1 && d > 26 ? [[27, 7.03, 9 + Math.round(h / 2.2) * 2.2]] : [];
  });
  // логотип в небе: клетки с толщиной
  const sign = (rows, K, z0, y0, x0) => {
    const d = [];
    const q = (a, b, c, e, s) => { for (const p of [a, b, c, a, c, e]) d.push(...p, s); };
    rows.forEach((word, r) => { const { cells, w } = logoCells(word), on = new Set(cells.map(String)); for (const [cx, cy] of cells) { const x = x0 + (cx - w / 2) * K, y = y0 - cy * K - r * 13.5 * K, z = z0, X = x + K, Y = y + K, Z = z - K * 1.4; q([x, y, z], [X, y, z], [X, Y, z], [x, Y, z], 0);
      if (!on.has([cx + 1, cy].join())) q([X, y, z], [X, y, Z], [X, Y, Z], [X, Y, z], 1); if (!on.has([cx - 1, cy].join())) q([x, y, Z], [x, y, z], [x, Y, z], [x, Y, Z], 1); if (!on.has([cx, cy + 1].join())) q([x, y, Z], [X, y, Z], [X, y, z], [x, y, z], 1); } });
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao); vbo(new Float32Array(d)); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 16, 0); gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 16, 12); gl.enableVertexAttribArray(0); gl.enableVertexAttribArray(1); return { vao, n: d.length / 4 };
  };
  const signs = [sign(["STRAY  SOULS"], 2.62, -70, 139, 133), sign(["STRAY", "SOULS"], 2.5, -70, 192, 137)];
  const seaVAO = gl.createVertexArray(); gl.bindVertexArray(seaVAO); { const d = [], cuts = [-900, -300, -100, 0, 60, 120, 180, 240, 340, 520, 1100]; for (let i = 0; i < 10; i++) for (let j = 0; j < 10; j++) { const [a, b, c, e] = [cuts[i], cuts[i + 1], cuts[j], cuts[j + 1]]; d.push(a, c, b, c, b, e, a, c, b, e, a, e); } vbo(new Float32Array(d)); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); gl.enableVertexAttribArray(0); }
  const empty = gl.createVertexArray();

  // ---------- Текстуры блоков ----------
  const cut = document.createElement("canvas"); cut.width = 16; cut.height = image.height;
  const cx = cut.getContext("2d", { willReadFrequently: true }); cx.drawImage(image, 0, 0);
  const pix = cx.getImageData(0, 0, 16, 16 * TILES.length).data;
  for (let t = 0; t < TILES.length; t++) {                       // прозрачным точкам даём средний цвет, иначе листва вдали чернеет
    const sum = [0, 0, 0, 0], from = t * 1024;
    for (let i = from; i < from + 1024; i += 4) if (pix[i + 3] > 200) { for (let k = 0; k < 3; k++) sum[k] += pix[i + k]; sum[3]++; }
    if (sum[3]) for (let i = from; i < from + 1024; i += 4) if (pix[i + 3] === 0) for (let k = 0; k < 3; k++) pix[i + k] = sum[k] / sum[3];
  }
  const UNIT = { uTex: 0, uShadow: 1, uRefl: 2, uScene: 3, uDepth: 4, uA: 5, uBloom: 6, uRays: 7, uNoise: 8 };
  const bind = (unit, tex, target = gl.TEXTURE_2D) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(target, tex); };
  const blockTex = gl.createTexture(); bind(0, blockTex, gl.TEXTURE_2D_ARRAY);
  gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA, 16, 16, TILES.length, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(pix.buffer)); gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  {                                                              // шум: 64x64 клетки по 4 точки, плавный и бесшовный
    const d = new Uint8Array(256 * 256), g = Array.from({ length: 4096 }, () => Math.random());
    for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) { const X = x >> 2, Y = y >> 2, u = smooth(0, 1, (x & 3) / 4), v = smooth(0, 1, (y & 3) / 4), a = (i, j) => g[(X + i & 63) + (Y + j & 63) * 64]; d[x + y * 256] = 255 * mix(mix(a(0, 0), a(1, 0), u), mix(a(0, 1), a(1, 1), u), v); }
    bind(8, gl.createTexture()); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 256, 256, 0, gl.RED, gl.UNSIGNED_BYTE, d); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  }
  const ani = gl.getExtension("EXT_texture_filter_anisotropic"); bind(0, blockTex, gl.TEXTURE_2D_ARRAY); if (ani && !phone) gl.texParameteri(gl.TEXTURE_2D_ARRAY, ani.TEXTURE_MAX_ANISOTROPY_EXT, 4);

  // ---------- Холсты ----------
  const texture = (w, h, fmt, filter = gl.LINEAR) => { const t = gl.createTexture(); bind(5, t); gl.texStorage2D(gl.TEXTURE_2D, 1, fmt, w, h); for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, filter], [gl.TEXTURE_MAG_FILTER, filter], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v); return t; };
  const target = (w, h, { color = gl.getExtension("EXT_color_buffer_float") ? gl.R11F_G11F_B10F : gl.RGBA16F, depth = 0, samples = 0 } = {}) => {
    const f = gl.createFramebuffer(), o = { f, w, h, free: [] }; gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    const buf = (fmt, at) => { const r = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, r); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, fmt, w, h); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, at, gl.RENDERBUFFER, r); o.free.push(() => gl.deleteRenderbuffer(r)); };
    if (color) { if (samples) buf(color, gl.COLOR_ATTACHMENT0); else { o.c = texture(w, h, color); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, o.c, 0); o.free.push(() => gl.deleteTexture(o.c)); } }
    if (depth === 1) buf(gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT);
    if (depth === 2) { o.d = texture(w, h, gl.DEPTH_COMPONENT24, gl.NEAREST); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, o.d, 0); o.free.push(() => gl.deleteTexture(o.d)); }
    o.kill = () => { o.free.forEach((x) => x()); gl.deleteFramebuffer(f); }; return o;
  };
  const SH = phone ? 1024 : 2048, shadow = target(SH, SH, { color: 0, depth: 2 });
  bind(1, shadow.d); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
  // Уровни качества: доля разрешения, сглаживание, отражение мира, лучи
  const LEVELS = [{ s: 1, aa: 4, mirror: 1, rays: 1 }, { s: 1, aa: 0, mirror: 2, rays: 1, once: 1 }, { s: .8, aa: 0, mirror: 2, rays: 1, once: 1 }, { s: .66, aa: 0, mirror: 2, rays: 1, once: 1 }, { s: .55, aa: 0, mirror: 0, rays: 0, once: 1 }];       // mirror 2: отражение через кадр
  let level = 1, T = null, W = 0, H = 0;
  const resize = () => {
    const q = LEVELS[level], px = Math.min(devicePixelRatio || 1, phone ? 1.5 : 1.25) * q.s, w = Math.max(2, Math.round(innerWidth * px)), h = Math.max(2, Math.round(canvas.clientHeight * px));
    if (T && w === W && h === H && T.level === level) return;
    W = w; H = h; canvas.width = w; canvas.height = h;
    if (T) for (const t of [T.ms, T.a, T.b, T.refl, T.r1, T.r2, ...T.bloom]) t?.kill();
    const half = (v, k) => Math.max(2, Math.floor(v / k));
    T = { level, fresh: true, ms: q.aa ? target(w, h, { depth: 1, samples: Math.min(q.aa, gl.getParameter(gl.MAX_SAMPLES)) }) : null, a: target(w, h, { depth: 2 }), b: target(w, h, { depth: 2 }), refl: q.mirror ? target(half(w, 2), half(h, 2), { depth: 1 }) : null, r1: target(half(w, 4), half(h, 4)), r2: target(half(w, 4), half(h, 4)), bloom: [2, 4, 8, 16, 32, 64].map((k) => target(half(w, k), half(h, k))) };
  };

  // ---------- Состояние ----------
  let wait = 0, shadowM = null, shade = 1, shadeSoft = 1, odd = false, time = 0, last = 0, off_ = false, mouse = [0, 0], soft = [0, 0], where = "home", along = 0, alongSoft = 0, push = 0, fade = calm ? 0 : 1, shadowKey = "", failed = false, dive = null; const ears = new AbortController();
  const tall = () => innerWidth / innerHeight < .8;
  const read = (s) => { const k = tall() ? { ...s, ...s.m } : s, sky = SKIES[k.title ? api.hour : k.sky]; return { eye: k.eye, look: k.look, fov: k.fov, shift: k.shift || [0, 0], sky, focus: k.focus, size: k.size, clouds: k.clouds || 0, title: k.title || 0, via: k.via }; };
  const blendSky = (a, b, t) => {
    const o = {}; for (const k in a) o[k] = Array.isArray(a[k]) ? mix3(a[k], b[k], t) : mix(a[k], b[k], t);
    if (dot(norm(a.dir), norm(b.dir)) < .8) { o.dir = t < .5 ? a.dir : b.dir; const dip = smooth(0, .13, Math.abs(t - .5)); o.sun = o.sun.map((v) => v * dip); }      // солнце и луна меняются незаметно
    o.dir = norm(o.dir); return o;
  };
  const catmull = (a, b, c, d, t) => b.map((v, i) => .5 * (2 * v + (c[i] - a[i]) * t + (2 * a[i] - 5 * v + 4 * c[i] - d[i]) * t * t + (3 * v - a[i] - 3 * c[i] + d[i]) * t ** 3));
  // Нырок: из любого места камера подлетает к порталу и проходит сквозь него. dive.k идёт от 0 до 1
  const diving = () => {
    const p = dive.from, g = read(SCENES.join), door = WORLD.point.portal, a = smooth(0, .62, dive.k), b = smooth(.5, 1, dive.k) ** 2;
    const near = [door[0] + .2, door[1] + .4, door[2] + 1.2], eye = mix3(mix3(p.eye, g.eye, a), near, b);
    return { ...p, eye, look: mix3(mix3(p.look, door, a), [door[0], door[1], door[2] - 6], b), fov: mix(mix(p.fov, 44, a), 78, b), shift: [mix(p.shift[0], 0, a), mix(p.shift[1], 0, a)], sky: blendSky(p.sky, { ...g.sky, dir: norm(g.sky.dir) }, a), focus: mix3(p.focus, g.focus, a), size: Math.max(mix(p.size, g.size, a), 60), clouds: mix(p.clouds, 0, a), title: p.title * (1 - smooth(0, .4, a)) };
  };
  const pose = () => {
    if (dive?.from) return diving();
    if (where !== "home") { const s = read(SCENES[where]); return { ...s, shift: [s.shift[0], s.shift[1] + (api.lift ? .26 : 0)], sky: { ...s.sky, dir: norm(s.sky.dir) } }; }
    const u = clamp(alongSoft) * (FLIGHT.length - 1), i = Math.min(FLIGHT.length - 2, Math.floor(u)), t = smooth(0, 1, u - i), S = [i - 1, i, i + 1, i + 2].map((k) => read(FLIGHT[clamp(k, 0, FLIGHT.length - 1)]));
    const [, a, b] = S;
    const curve = (k) => { const at = (x) => catmull(S[0][k], a[k], b[k], S[3][k], x), p = at(t); if (!a.via) return p; const mid = at(.5), w = 16 * t * t * (1 - t) * (1 - t); return p.map((v, j) => v + (a.via[k][j] - mid[j]) * w); };
    return { eye: curve("eye"), look: curve("look"), fov: mix(a.fov, b.fov, t), shift: [mix(a.shift[0], b.shift[0], t), mix(a.shift[1], b.shift[1], t)], sky: blendSky(a.sky, b.sky, t), focus: mix3(a.focus, b.focus, t), size: Math.max(mix(a.size, b.size, t), 40 + 90 * Math.sin(t * Math.PI)), clouds: smooth(.45, .95, mix(a.clouds, b.clouds, t)), title: a.title ? 1 - smooth(.1, .5, t) : 0 };
  };

  const drawBlocks = (name, M, o) => {
    use(name, { uM: M, uModel: I, ...o }); drawLand(M, frame.uEye, o.fine);
    set({ uModel: rotorM(time * .35) }); gl.bindVertexArray(rotor.vao); gl.drawElements(gl.TRIANGLES, rotor.n, gl.UNSIGNED_INT, 0);
  };
  const drawWorld = (M, o, cover) => {                              // сначала глубина без цвета, потом свет только для видимых пикселей
    if (!cover && LEVELS[level].once) return drawBlocks("world", M, { ...o, uSolid: 0 });       // без сглаживания дешевле одним проходом: ближнее уже рисуется первым
    if (cover) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.colorMask(false, false, false, false); drawBlocks("pre", M, o); gl.colorMask(true, true, true, true); gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.depthFunc(gl.EQUAL); gl.depthMask(false); drawBlocks("world", M, { ...o, uSolid: 1 }); gl.depthFunc(gl.LEQUAL); gl.depthMask(true);
  };
  const drawClouds = (M, p) => { use("cloud", { uM: M, uDrift: [time * .9, p.clouds * 90, 9, 1], uDim: .9 }); gl.bindVertexArray(high.vao); gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, high.n); if (p.clouds > .01) { set({ uDrift: [time * .5, mix(-62, 0, p.clouds), 30, 1], uDim: .66 }); gl.bindVertexArray(low.vao); gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, low.n); } };
  const drawTitle = (M, p) => { if (p.title < .01) return; const s = signs[tall() ? 1 : 0]; use("title", { uM: M, uShow: p.title }); gl.bindVertexArray(s.vao); gl.drawArrays(gl.TRIANGLES, 0, s.n); };
  const full = () => { gl.bindVertexArray(empty); gl.drawArrays(gl.TRIANGLES, 0, 3); };
  const into = (t, clear) => { gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.f : null); gl.viewport(0, 0, t ? t.w : W, t ? t.h : H); if (clear) gl.clear(clear); };
  const dust = (kind, count, at, span, power = 1) => { if (power < .02 || api.only !== undefined && api.only !== kind) return; set({ uKind: kind, uAt: at, uSpan: span, uPower: power }); gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count); };

  const draw = (dt) => {
    resize();
    time += dt; push = Math.min(1, push + dt / 2.6); fade = Math.max(0, fade - dt / .55);
    alongSoft += (along - alongSoft) * (1 - Math.exp(-dt * (api.eased ? 16 : 5))); if (Math.abs(along - alongSoft) < .00002) alongSoft = along;
    shadeSoft += ((where === "home" || where === "map" ? shade : .62) - shadeSoft) * (1 - Math.exp(-dt * 5));
    soft = soft.map((v, i) => v + (mouse[i] - v) * (1 - Math.exp(-dt * 2.4)));
    if (dive) { dive.from ||= pose(); dive.k = Math.min(1, dive.k + dt / dive.time); }
    const p = pose(), s = p.sky, q = LEVELS[level];
    // лёгкое дыхание камеры, мышь чуть сдвигает взгляд, при смене раздела кадр подъезжает
    const F0 = norm(p.look.map((v, i) => v - p.eye[i])), R0 = norm(cross(F0, [0, 1, 0])), reach = Math.hypot(...p.look.map((v, i) => v - p.eye[i])), back = (1 - smooth(0, 1, push)) * reach * .09;
    const sway = calm ? 0 : 1, mx = (soft[0] * .022 + Math.sin(time * .17) * .006) * reach * sway, my = (-soft[1] * .012 + Math.sin(time * .23) * .003) * reach * sway;
    const eye = p.eye.map((v, i) => v + R0[i] * mx + (i === 1 ? my : 0) - F0[i] * back);
    api.eye = eye; const cam = camera(eye, p.look, p.fov, p.shift, W / H);

    // ---------- Тени от солнца. Перерисовываем, только если сдвинулось солнце или место ----------
    const L = s.dir, r = p.size, sr = norm(cross(L, [0, 1, 0])), su = cross(sr, L), tex = 2 * r / SH, snap = (v) => Math.round(v / tex) * tex, f = p.focus, cxs = snap(dot(f, sr)), cys = snap(dot(f, su)), czs = dot(f, L);
    const SM = new Float32Array([sr[0] / r, su[0] / r, -L[0] / 190, 0, sr[1] / r, su[1] / r, -L[1] / 190, 0, sr[2] / r, su[2] / r, -L[2] / 190, 0, -cxs / r, -cys / r, czs / 190, 1]);
    frame = { uEye: eye, uSunDir: L, uSun: s.sun, uZen: s.zen, uHor: s.hor, uGlow: s.glow, uAmb: s.amb, uLow: s.low, uFog: s.fog, uTime: time % 3000, uLamp: s.lamp, uStar: s.star, uSM: SM, uSoft: 1.5 / SH, uF: cam.F, uR: cam.R, uU: cam.U, uK: cam.K, uShift: cam.shift, uNF: [NEAR, FAR], uRes: [W, H], ...UNIT };
    gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    const key = [...L, r, cxs, cys].map((v) => v.toFixed(3)).join();
    if (key !== shadowKey && (!shadowKey || calm || ++wait >= (level ? 3 : 1))) {      // в полёте на слабых картах тени обновляются раз в три кадра
      shadowKey = key; wait = 0; shadowM = SM; bind(1, null); into(shadow, gl.DEPTH_BUFFER_BIT); gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.6, 3);
      use("depth", { uM: SM, uModel: I }); drawLand(SM, eye, 70, L); set({ uModel: rotorM(time * .35) }); gl.bindVertexArray(rotor.vao); gl.drawElements(gl.TRIANGLES, rotor.n, gl.UNSIGNED_INT, 0);
      gl.disable(gl.POLYGON_OFFSET_FILL);
    }
    bind(1, shadow.d); frame.uSM = shadowM;

    // ---------- Отражение ----------
    if (T.refl && (q.mirror === 1 || odd || calm || T.fresh)) {
      T.fresh = false;
      const M2 = new Float32Array(cam.M); for (let k = 0; k < 4; k++) { M2[4 + k] = -cam.M[4 + k]; M2[12 + k] = cam.M[12 + k] + cam.M[4 + k] * 2 * SEA; }
      bind(2, null); into(T.refl, gl.DEPTH_BUFFER_BIT);
      gl.depthMask(false); use("sky", { uFlip: 1 }); full(); gl.depthMask(true);
      frame.uEye = [eye[0], 2 * SEA - eye[1], eye[2]]; drawClouds(M2, { clouds: 0 }); drawTitle(M2, p); drawBlocks("world", M2, { uClip: 1, uFlat: 1, uSolid: 0, fine: 0 }); frame.uEye = eye;
      bind(2, T.refl.c);
    }
    odd = !odd;
    // ---------- Мир ----------
    into(T.ms || T.a, gl.DEPTH_BUFFER_BIT | gl.COLOR_BUFFER_BIT);
    drawWorld(cam.M, { uClip: 0, uFlat: T.ms ? 0 : 1, fine: phone ? 70 : 125 }, !!T.ms);
    drawTitle(cam.M, p); drawClouds(cam.M, p);
    gl.depthMask(false); use("sky", { uFlip: 0 }); full(); gl.depthMask(true);
    const blit = (a, b, bits) => { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, a.f); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, b.f); gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, bits, gl.NEAREST); };
    if (T.ms) { blit(T.ms, T.a, gl.COLOR_BUFFER_BIT); blit(T.ms, T.a, gl.DEPTH_BUFFER_BIT); }
    blit(T.a, T.b, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    // ---------- Вода, водопад, частицы ----------
    into(T.a); bind(3, T.b.c); bind(4, T.b.d);
    use("water", { uM: cam.M, uMirror: T.refl ? 1 : 0 }); gl.bindVertexArray(seaVAO); gl.drawArrays(gl.TRIANGLES, 0, 600);
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
    use("fall", { uM: cam.M }); gl.bindVertexArray(empty); gl.drawArrays(gl.TRIANGLES, 0, 144);
    use("dust", { uM: cam.M });
    const P0 = WORLD.point, near = (a, d) => 1 - smooth(d * .6, d, Math.hypot(a[0] - eye[0], a[2] - eye[2]));
    for (const c of WORLD.smoke) dust(5, 14, c, 0);
    dust(7, 46, [WORLD.fall[0] + .5, SEA, WORLD.fall[1] + 1], 0);
    dust(6, 21, [112, 78, 66], 0, clamp(1 - s.star * 1.4));
    dust(2, phone ? 70 : 150, [P0.fire[0] - 9, 33, P0.fire[2] - 6], 30); dust(2, 60, [158, 34, 120], 44);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    dust(1, 70, P0.fire, 0); dust(5, 0, P0.fire, 0);
    dust(0, phone ? 60 : 130, [70, 31, 110], 90, clamp(s.star * 1.3 + (s.lamp > .9 ? .35 : 0)));
    dust(3, phone ? 80 : 180, eye.map((v, i) => v + cam.F[i] * 16), 34, clamp(1 - s.star * .8));
    dust(4, 46 * 7, [P0.portal[0], P0.portal[1] - 4, P0.portal[2]], 9, near(P0.portal, 260)); dust(4, 46 * 7, [P0.fire[0], P0.fire[1] + 1, P0.fire[2]], 12, near(P0.fire, 220) * .9);
    gl.blendFunc(gl.ONE, gl.ONE); use("beam", { uM: cam.M, uAt: P0.beacon, uAngle: time * .42 }); gl.bindVertexArray(empty); gl.drawArrays(gl.TRIANGLES, 0, 12);
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
    // ---------- Лучи, свечение, сборка кадра ----------
    if (q.rays) { into(T.r1); use("rays"); full(); into(T.r2); bind(5, T.r1.c); use("blur", { uD: [1 / T.r1.w, 0] }); full(); into(T.r1); bind(5, T.r2.c); set({ uD: [0, 1 / T.r1.h] }); full(); }
    let from = T.a; use("down"); T.bloom.forEach((b, i) => { into(b); bind(5, from.c); set({ uD: [1 / from.w, 1 / from.h], uCut: i ? 0 : .75 / s.ex }); full(); from = b; });
    use("up"); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); for (let i = T.bloom.length - 1; i > 0; i--) { into(T.bloom[i - 1]); bind(5, T.bloom[i].c); set({ uD: [1 / T.bloom[i].w, 1 / T.bloom[i].h] }); full(); } gl.disable(gl.BLEND);
    into(null); bind(5, T.a.c); bind(6, T.bloom[0].c); bind(7, T.r1.c); use("final", { uEx: s.ex, uRayOn: q.rays ? s.ray : 0, uFade: dive ? smooth(.80, .98, dive.k) : smooth(0, 1, fade), uTint: dive ? [.34, .16, .62] : [.035, .055, .085], uAA: q.aa ? 0 : 1, uShade: shadeSoft, uTall: tall() ? 1 : 0 }); full();
  };

  // ---------- Цикл и подстройка под видеокарту ----------
  let slow = 0, count = 0, settle = 0, spent = 0, quick = 0, best = 1;       // best: выше этого уровня сами не поднимаемся
  const loop = (t) => {
    if (failed) return;
    requestAnimationFrame(loop);
    if (off_ || document.hidden) { last = t; count = slow = spent = 0; return; }
    if (t - last < 1000 / api.cap - 3) return;                     // чаще, чем просили, не рисуем: лаунчер не игра
    const ms = t - last; last = t;
    draw(clamp(ms / 1000, 0, .05));
    if (++settle < 40 || ms > 250 || api.cap < 60) return;
    slow += ms > 25; spent += ms;
    if (++count >= 45) {
      if (slow > 38 && level === LEVELS.length - 1) return api.onSlow();      // и на самом простом уровне рывки: пусть остаётся картинка
      if (slow > 20 && level < LEVELS.length - 1) { best = ++level; settle = 0; quick = 0; }              // не успеваем: проще и выше уже не поднимаемся
      else if (spent / count < 16.2 && level > best && ++quick >= 3) { level--; settle = 0; quick = 0; }     // пару секунд всё успевали: пробуем чётче
      count = slow = spent = 0;
    }
  };
  canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); if (!failed) api.onSlow(); failed = true; }, { signal: ears.signal });
  addEventListener("pointermove", (e) => { if (e.pointerType === "mouse") mouse = [e.clientX / innerWidth * 2 - 1, e.clientY / innerHeight * 2 - 1]; }, { passive: true, signal: ears.signal });
  Object.assign(api, {
    ready: true, info: () => ({ level, ms: api.ms, size: [W, H], gpu: gl.getExtension("WEBGL_debug_renderer_info") ? gl.getParameter(0x9246) : "" }),
    path(v, jump) { along = v; if (jump || calm) { alongSoft = v; if (calm) draw(0); } },
    scene(name) { if (name === where) return; where = name === "home" || SCENES[name] ? name : "home"; push = calm ? 1 : 0; fade = calm ? 0 : .9; alongSoft = along; if (calm) draw(0); },
    shade(v) { shade = v; if (calm) shadeSoft = v; }, pause(v) { off_ = v; }, draw,
    dive(seconds = 2.6) { dive = { k: 0, time: seconds, from: null }; }, surface() { dive = null; fade = 1; },
    stop() { failed = true; ears.abort(); api.ready = false; gl.getExtension("WEBGL_lose_context")?.loseContext(); }, finish() { push = 1; fade = 0; alongSoft = along; }, quality(v) { level = v; }, LEVELS,
  });
  if (api.wantScene && SCENES[api.wantScene]) where = api.wantScene; api.path(api.want || 0, true);
  if (!calm) {                                                    // меряем видеокарту на трёх кадрах и сразу берём подходящее качество
    const px = new Uint8Array(4), sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const measure = () => { level = 1; draw(0); draw(0); sync(); const t = performance.now(); for (let i = 0; i < 4; i++) draw(.001); sync(); return (performance.now() - t) / 4; };
    // Меряем на первом уровне. Каждый следующий легче примерно в полтора раза, так что кадр выходит за 11-13 мс из 16, с запасом. На сайте планка другая
    const pick = (ms) => ms < 5 ? 0 : ms < 11 ? 1 : ms < 19 ? 2 : ms < 32 ? 3 : 4;
    const ms = measure();
    if (ms > 60) { ears.abort(); gl.getExtension("WEBGL_lose_context")?.loseContext(); return false; }       // видеокарты по сути нет
    best = level = pick(ms); time = 0; api.ms = ms;
    // Пока окно открывалось, компьютеру было не до нас. Меряем ещё два раза, начисто, и верим лучшему
    for (const at of [2500, 9000]) setTimeout(() => { if (failed || off_ || dive || level === 0) return; const now = time; api.ms = Math.min(api.ms, measure()); best = level = pick(api.ms); time = now; settle = 0; }, at);
  }
  draw(0);
  if (calm) addEventListener("resize", () => draw(0), { signal: ears.signal }); else requestAnimationFrame((t) => { last = t; requestAnimationFrame(loop); });
  return true;
};
return Object.assign(api, { start, SCENES, FLIGHT, SKIES });
})();
