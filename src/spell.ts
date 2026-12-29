interface WordReader {
  spell(text: string, language: string): string;
  letters(word: string): string[];
}

type Swap = [from: RegExp, to: string | ((s: string) => string)];

export function wordReader(): WordReader {
  const LETTERS: Readonly<Record<string, string>> = {
    ar: "\u0621\u0627-\u063a\u0641-\u064a",
    bg: "А-ЪЬЮЯ-",
    ca: "A-Z·'-",
    cs: "A-ZÁÉÍÓÚÝČĎĚŇŘŠŤŮŽ'-",
    cy: "A-JL-PR-UWY'-",
    da: "A-ZÅÆØ-",
    el: "Α-Ω-",
    fa: "\u0621\u0622\u0626-\u0628\u062a-\u063a\u0641\u0642\u0644-\u0648\u067e\u0686\u0698\u06a9\u06af\u06cc",
    fi: "A-ZÄÅÖ-",
    hi: "\u0901-\u0903\u0905-\u090b\u090f-\u0911\u0913-\u0928\u092a-\u0930\u0932\u0935-\u0939\u093c\u093e-\u0943\u0947-\u0949\u094b-\u094dA-Z' -",
    hr: "A-PR-VZĆČĐŠŽ-",
    hu: "A-ZÁÉÍÓÖÚÜŐŰ-",
    ja: "ぁ-ろわを-ゔーA-Z' -",
    ko: "가-힣",
    lt: "A-PR-VYZĄČĖĘĮŠŪŲŽ-",
    nb: "A-ZÅÆØ-",
    pl: "A-ZÓĄĆĘŁŃŚŹŻ-",
    ro: "A-ZÂÎĂȘȚ'-",
    ru: "А-Я-",
    sr: "A-PR-VZĆČĐŠŽ-",
    sv: "A-ZÄÅÖ-",
    th: "\u0e01\u0e02\u0e04\u0e06-\u0e2e\u0e30-\u0e39\u0e40-\u0e45\u0e47-\u0e4d",
    tr: "A-PR-VYZÇÖÜĞİŞ'-",
    uk: "А-ЩЬЮЯҐЄІЇ'-",
    vi: "A-EGHIK-VXYÀ-ÃÈ-ÊÌÍÒ-ÕÙÚÝĂĐĨŨƠƯẠ-ỹ ",
  };
  const digraph: Swap = [/[\u01c4-\u01cc]/g, (c) => c.normalize("NFKC")];
  const nordic: Swap[] = [[/ä/gi, "æ"], [/ö/gi, "ø"]];
  const SERBIAN = "A B V G D Đ E Ž Z I J K L LJ M N NJ O P R S T Ć U F H C Č DŽ Š".split(" ");
  const SWAPS: Readonly<Record<string, Swap[]>> = {
    ar: [[/\u0649[\u0654\u0674]|\u0626/g, "\u064a"], [/\u0624/g, "\u0648"], [/[\u0622\u0623\u0625]/g, "\u0627"], [/\u06a9/g, "\u0643"], [/[\ufef5-\ufefc]/g, "\u0644\u0627"]],
    da: nordic,
    fa: [[/[^]+/, (s) => s.normalize("NFKC")], [/[\u0649\u064a]/g, "\u06cc"], [/\u0643/g, "\u06a9"], [/[\u0629\u06be\u06c0\u06d5]/g, "\u0647"], [/[\u0623\u0625\u0671]/g, "\u0627"], [/\u0624/g, "\u0648"]],
    hr: [digraph],
    hu: [[/[ôõ]/gi, "ő"], [/[ûũ]/gi, "ű"]],
    ja: [[/^[-' ]*[a-z][-' a-z]*$/i, (s) => kana(s) || s], [/[\u30a1-\u30f6\uff66-\uff9f]+/g, (s) => s.normalize("NFKC").replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 96))]],
    nb: nordic,
    ro: [[/ş/gi, "ș"], [/ţ/gi, "ț"]],
    ru: [[/ё/gi, "е"]],
    sr: [digraph, [/[\u0402-\u045f]/g, (c) => SERBIAN["АБВГДЂЕЖЗИЈКЛЉМНЊОПРСТЋУФХЦЧЏШ".indexOf(c.toUpperCase())] || c]],
    th: [[/[\u00ad\u200b-\u200f\u2060\ufeff]/g, ""], [/\u0e4d([\u0e48-\u0e4b]?)\u0e32/g, "$1\u0e33"], [/\u0e33([\u0e48-\u0e4b])/g, "$1\u0e33"], [/\u0e40\u0e40/g, "\u0e41"], [/([\u0e48-\u0e4c])([\u0e31\u0e34-\u0e39\u0e47])/g, "$2$1"]],
    tr: [[/ș/gi, "ş"]],
    vi: [[/\s+/g, " "]],
  };
  const KANA = "|あいうえお k|かきくけこ s|さしすせそ t|たちつてと n|なにぬねの h|はひふへほ m|まみむめも y|や-ゆ-よ r|らりるれろ w|わ---を w|う-ぃ-ぇ- wh|う----ぉ g|がぎぐげご z|ざじずぜぞ d|だぢづでど b|ばびぶべぼ p|ぱぴぷぺぽ c|か-く-こ x|ぁぃぅぇぉ l|ぁぃぅぇぉ ky|きゃ-ゅ-ょ sy|しゃ-ゅ-ょ ty|ちゃ-ゅ-ょ cy|ちゃ-ゅ-ょ ny|にゃ-ゅ-ょ hy|ひゃ-ゅ-ょ my|みゃ-ゅ-ょ ry|りゃ-ゅ-ょ gy|ぎゃ-ゅ-ょ zy|じゃ-ゅ-ょ jy|じゃ-ゅ-ょ by|びゃ-ゅ-ょ py|ぴゃ-ゅ-ょ dy|ぢゃ-ゅ-ょ xy|ゃ-ゅ-ょ ly|ゃ-ゅ-ょ sh|しゃ=ゅぇょ ch|ちゃ=ゅぇょ j|じゃ=ゅぇょ f|ふぁぃ=ぇぉ v|ゔぁぃ=ぇぉ ts|つぁぃ=ぇぉ q|くぁぃ=ぇぉ fy|ふ--ゅ-- th|て-ぃゅ-- dh|で-ぃゅ-- tw|と--ぅ-- dw|ど--ぅ-- gw|ぐぁ---- dz|--づ-- dj|-ぢ--- xt|--っ-- lt|--っ-- xts|--っ-- lts|--っ--";
  const kanaOf = new Map<string, string>();
  const kana = (text: string): string => {
    if (!kanaOf.size) {
      for (const row of KANA.split(" ")) {
        const [onset = "", cells = ""] = row.split("|");
        const first = cells.length > 5 ? cells.charAt(0) : "";
        [...cells.slice(-5)].forEach((c, i) => { if (c !== "-") kanaOf.set(onset + "aiueo".charAt(i), first + (c === "=" ? "" : c)); });
      }
    }
    let out = "";
    for (let s = text.toLowerCase(); s; ) {
      let m = /^(?:[ '-]|n[n']|m(?=[bmp]))/.exec(s);
      let k = "";
      if (m) k = s[0] === "-" ? "ー" : /^[mn]/.test(s) ? "ん" : "";
      else {
        m = /^[a-z]*?[aiueo]/.exec(s);
        k = (m && kanaOf.get(m[0])) || "";
        if (!k) {
          m = /^(?:n(?![aiueoy])|t(?=ch)|([^aiueon])(?=\1))/.exec(s);
          if (!m) return "";
          k = s[0] === "n" ? "ん" : "っ";
        }
      }
      out += k;
      s = s.slice(m?.[0].length);
    }
    return out;
  };
  const TONES = /[\u0300\u0301\u0303\u0309\u0323]/g;
  const RHYME = /^(NGH?|GH|[CKNPT]H|TR|(?:GI|QU)(?=[AĂÂEÊIOÔƠUƯY])|[BCDĐGHKLMNPRSTVX]|)([AĂÂEÊIOÔƠUƯY]+)(?:CH?|M|NG?|NH|P|T|)$/;
  const CORES = " A Ă Â E Ê I O Ô Ơ U Ư Y AI AO AU AY ÂU ÂY EO ÊU IA IÊ IU OA OĂ OE OI ÔI ƠI OO UA UÂ UÊ UI UÔ UƠ UY ƯA ƯI ƯƠ ƯU YÊ IÊU YÊU OAI OAY OAO OEO UÔI ƯƠI ƯƠU UYA UYÊ UYU UÂY ";
  const toned = (part: string): string => {
    const open = part.normalize("NFD");
    const tones = open.match(TONES);
    if (!tones || tones.length > 1) return part;
    const bare = open.replace(TONES, "").normalize("NFC");
    const [, onset = "", core = ""] = RHYME.exec(bare) ?? [];
    if (!core || !CORES.includes(` ${core} `)) return part;
    const shaped = /.*[ĂÂÊÔƠƯ]/.exec(core);
    const at = onset.length + (shaped ? shaped[0].length : bare.length > onset.length + core.length ? core.length : core.length > 2 ? 2 : 1);
    return (bare.slice(0, at) + tones[0] + bare.slice(at)).normalize("NFC");
  };
  const syllables = (word: string): string => word.trim().split(/ +/).map(toned).join(" ");
  const FOLDS = new Map([...["\u00b4", '"', "`", "\u2019", "\u2018", "\u02bc", "\u2032"].map((c): [string, string] => [c, "'"]), ["Æ", "AE"], ["Œ", "OE"], ["Ø", "O"], ["Đ", "D"], ["Ł", "L"], ["Ŀ", "L"], ["Ħ", "H"], ["Ŧ", "T"], ["ẞ", "SS"]]);
  const strays = new Map<string, RegExp>();
  const spell = (text: string, language: string): string => {
    const code = language.split("-")[0] ?? "";
    const stray = strays.get(code) ?? new RegExp(`[^${LETTERS[code] ?? "A-Z'-"}]`, "gu");
    strays.set(code, stray);
    const upper = (s: string): string => s.toLocaleUpperCase(language);
    const fits = (s: string): boolean => upper(s).search(stray) < 0;
    let word = text.trim().normalize("NFC");
    for (const [from, to] of SWAPS[code] ?? []) word = typeof to === "string" ? word.replace(from, to) : word.replace(from, to);
    if (code !== "hi" && code !== "ja") {
      word = word.replace(/[^A-Za-z]/g, (c) => {
        if (fits(c)) return c;
        const bare = c.normalize(/[\uff21-\uff3a\uff41-\uff5a\u24b6-\u24e9\u01c4-\u01cc\u01f1-\u01f3]/.test(c) ? "NFKD" : "NFD").replace(/[\u0300-\u036f]/g, "");
        const plain = FOLDS.get(bare.toUpperCase()) ?? bare;
        return /^['A-Z]+$/i.test(plain) && fits(plain) ? plain : c;
      });
    }
    word = upper(word);
    if (code === "el" || code === "hi") word = word.normalize("NFD");
    if (code === "vi") word = syllables(word);
    word = word.slice(0, 45).replace(stray, "").replace(/-+$/, "");
    return code === "vi" ? syllables(word) : word;
  };
  const PIECES = /[\p{Script=Arabic}\u0640][\p{Script=Arabic}\p{M}\u0640\u200c\u200d]*|\u115f?[\u1161-\u1175][\u11a8-\u11c2]?|(?:\P{M}\p{M}*\u094d\u200d?)*\P{M}[\p{M}\u0e33]*|\p{M}+/gu;
  const letters = (word: string): string[] => word.match(PIECES) ?? [];
  return { spell, letters };
}
