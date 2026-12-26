import { ANGLE_STEP, int32, numValue, Q16, quantField, readValues, settle, type KindSpec, type Spec } from "./def.js";
import type { Ent } from "./types.js";

export interface Fast {
  read(e: Ent, out: Float64Array): void;
  settle(e: Ent, out: Float64Array): boolean;
  measure(e: Ent, q: Int32Array, qi: number, f: Float64Array, fi: number): boolean;
}

function plain(k: KindSpec): Fast {
  return {
    read: (e, out) => readValues(e, k, out),
    settle: (e, out) => {
      const bad = settle(e, k);
      readValues(e, k, out);
      return bad === "";
    },
    measure: () => false,
  };
}

function build(k: KindSpec, spec: Spec): Fast {
  const max = spec.wide ? 2147483647 : Q16;
  const at = k.keys.map((key) => `e[${JSON.stringify(key)}]`);
  const read = at.map((v, i) => `o[${i}]=${v};`).join("");
  const settled = at.map((v, i) => `v=${v};n=${k.ints[i] ? "I(v)" : "F(v)"};if(v!==n||v-v!==0){if(typeof v!=="number"||v-v!==0||n-n!==0)return false;${v}=n}o[${i}]=n;`).join("");
  const edge = spec.wide ? max : Q16;
  const place = `n=Math.round(v/${spec.unit});if(!(n<${edge}&&n>${-edge}))ok=false;n=n<${-max - 1}?${-max - 1}:n>${max}?${max}:n;`;
  const measured = at
    .slice(0, 3 + k.fields.length)
    .map((v, i) => {
      if (i < 3) return `v=${v};${place}q[a+${i}]=n;`;
      const type = k.fields[i - 3]?.type;
      const into = `f[b+${i - 3}]`;
      if (type === "num") return `v=${v};${place}${into}=n*${spec.unit};`;
      const whole = `v=${v};if(v-v!==0)ok=false;`;
      if (type === "int") return `${whole}${into}=I(v);`;
      if (type === "angle") return `${whole}${into}=((Math.round(v/${ANGLE_STEP})&255)<<24>>24)*${ANGLE_STEP};`;
      if (type === "flag") return `${whole}${into}=v?1:0;`;
      const top = type === "u8" ? 255 : 32767;
      return `n=Math.round(${v});if(!(n>=0&&n<=${top})){ok=false;n=n<0?0:${top}}${into}=n;`;
    })
    .join("");
  const make = new Function(
    "F",
    "I",
    `return{read(e,o){${read}},settle(e,o){let v,n;${settled}const p=e.parent;return p===null||(typeof p==="number"&&p>0&&p-p===0)},measure(e,q,a,f,b){let v,n,ok=true;${measured}return ok}}`,
  );
  return Reflect.apply(make, null, [Math.fround, int32]);
}

export function fastKind(k: KindSpec, spec: Spec): Fast {
  try {
    return build(k, spec);
  } catch {
    return plain(k);
  }
}

export function measureSlowly(e: Ent, k: KindSpec, spec: Spec, q: Int32Array, qi: number, f: Float64Array, fi: number, place: (v: number) => number): void {
  for (let i = 0; i < 3; i++) q[qi + i] = place(numValue(e[k.keys[i] ?? ""]));
  k.fields.forEach((fs, i) => {
    f[fi + i] = quantField(fs.type, numValue(e[fs.name]), spec);
  });
}
