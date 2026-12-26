'use strict';
/* Effets de texte : copie exacte de ceux du site (welcome.js). Toute modification doit être faite des deux côtés. */
const TFX = (function () {
    var L = [["none", "Aucun"]], F = {};
    function add(id, name, fn) { L.push([id, name]); F[id] = fn; }
    function sh(t) { return function (c) { return { textShadow: t.split("$").join(c) }; }; }
    function stack(n, dx, dy, col) { var a = []; for (var i = 1; i <= n; i++) a.push((dx * i).toFixed(3) + "em " + (dy * i).toFixed(3) + "em 0 " + col); return a.join(","); }
    function grad(g) { return function (c) { return { backgroundImage: g.split("$").join(c), webkitBackgroundClip: "text", backgroundClip: "text", color: "transparent", webkitTextFillColor: "transparent", textShadow: "none" }; }; }
    function line(w, col, fill, extra) { return function (c) { var o = { webkitTextStroke: w + "em " + (col || c), paintOrder: "stroke fill" }; if (fill) { o.color = fill; o.webkitTextFillColor = fill; } if (extra) o.textShadow = extra.split("$").join(c); return o; }; }

    add("glow", "Lueur", sh("0 0 .15em $,0 0 .35em $"));
    add("glowbig", "Grande lueur", sh("0 0 .1em $,0 0 .3em $,0 0 .6em $,0 0 1em $"));
    add("neon", "Néon", sh("0 0 .04em #fff,0 0 .1em #fff,0 0 .2em $,0 0 .45em $,0 0 .8em $"));
    add("neonline", "Néon creux", line(".025", "#fff", "transparent", "0 0 .15em $,0 0 .4em $"));
    add("halo", "Halo blanc", sh("0 0 .2em #fff,0 0 .5em #fff"));
    add("aura", "Aura", sh("0 -.05em .2em $,0 .05em .6em $"));
    add("soft", "Ombre douce", sh("0 .06em .25em rgba(0,0,0,.65)"));
    add("hard", "Ombre nette", sh(".07em .07em 0 rgba(0,0,0,.85)"));
    add("color", "Ombre colorée", sh(".08em .08em 0 $"));
    add("long", "Ombre longue", sh(stack(22, 0.02, 0.02, "rgba(0,0,0,.45)")));
    add("float", "Flottant", sh("0 .35em .2em rgba(0,0,0,.5)"));
    add("lift", "Relevé", sh("0 .02em 0 $,0 .2em .35em rgba(0,0,0,.6)"));
    add("d3", "3D", sh(stack(8, 0, 0.018, "$") + ",0 .22em .2em rgba(0,0,0,.55)"));
    add("d3side", "3D en biais", sh(stack(9, 0.016, 0.016, "$")));
    add("d3left", "3D vers la gauche", sh(stack(9, -0.016, 0.016, "$")));
    add("block", "Bloc 3D noir", sh(stack(10, 0.014, 0.014, "#111") + ",.2em .2em .25em rgba(0,0,0,.5)"));
    add("retro", "Rétro", sh(".05em .05em 0 $,.1em .1em 0 #1a1a1a"));
    add("retro3", "Rétro triple", sh(".05em .05em 0 $,.1em .1em 0 #ffd23f,.15em .15em 0 #2ec4b6"));
    add("echo", "Écho", sh(".12em 0 0 rgba(255,255,255,.35),.24em 0 0 rgba(255,255,255,.18),.36em 0 0 rgba(255,255,255,.08)"));
    add("echoc", "Écho coloré", sh("0 .14em 0 $,0 .28em 0 rgba(255,255,255,.2)"));
    add("glitch", "Glitch", sh("-.05em 0 0 #ff0050,.05em 0 0 #00e5ff"));
    add("ana", "Anaglyphe", sh(".08em .04em 0 rgba(255,0,0,.7),-.08em -.04em 0 rgba(0,120,255,.7)"));
    add("speed", "Vitesse", sh("-.1em 0 .03em $,-.22em 0 .08em $,-.4em 0 .15em $"));
    add("blur", "Fantôme", function () { return { color: "transparent", webkitTextFillColor: "transparent", textShadow: "0 0 .1em #fff" }; });
    add("outline", "Contour", line(".08", null));
    add("outbig", "Gros contour", line(".18", "#111"));
    add("sticker", "Autocollant", line(".2", "#fff", "#111", "0 .1em .2em rgba(0,0,0,.6)"));
    add("hollow", "Creux", line(".035", null, "transparent"));
    add("comic", "BD", line(".12", "#111", null, ".09em .09em 0 $"));
    add("double", "Double contour", line(".07", "#fff", null, "0 0 .02em $," + stack(1, 0.09, 0, "$") + "," + stack(1, -0.09, 0, "$") + "," + stack(1, 0, 0.09, "$") + "," + stack(1, 0, -0.09, "$")));
    add("fire", "Feu", sh("0 -.03em .08em #fff3a0,0 -.08em .15em #ffb000,0 -.15em .25em #ff5a00,0 -.25em .4em #d00000"));
    add("ice", "Glace", sh("0 0 .08em #fff,0 0 .2em #7fdcff,0 .08em .35em #1e78ff"));
    add("toxic", "Toxique", sh("0 0 .1em #baff00,0 0 .35em #39ff14,0 .1em .5em #0a7d00"));
    add("gfade", "Dégradé", grad("linear-gradient(180deg,#fff 20%,$)"));
    add("gside", "Dégradé côté", grad("linear-gradient(90deg,$,#fff)"));
    add("gold", "Or", grad("linear-gradient(180deg,#fff6b7,#f7c948 45%,#a86b00 55%,#ffe27a)"));
    add("silver", "Argent", grad("linear-gradient(180deg,#fff,#c7ccd6 45%,#6d7482 55%,#eef1f6)"));
    add("chrome", "Chrome", grad("linear-gradient(180deg,#e8f6ff,#5aa9e6 48%,#1b2a41 52%,#f4a261)"));
    add("rainbow", "Arc-en-ciel", grad("linear-gradient(90deg,#ff004c,#ff8a00,#ffe600,#1ee36b,#00b3ff,#8a2bff)"));
    add("sunset", "Coucher de soleil", grad("linear-gradient(180deg,#ffd166,#ff6b35 55%,#c9184a)"));
    add("ocean", "Océan", grad("linear-gradient(180deg,#caf0f8,#00b4d8 50%,#023e8a)"));
    add("candy", "Bonbon", grad("linear-gradient(90deg,#ff70a6,#b388ff,#70d6ff)"));
    add("lava", "Lave", grad("linear-gradient(180deg,#ffea00,#ff5400 50%,#6a040f)"));
    add("core", "CoreLab", grad("linear-gradient(135deg,#ff9a5a,#e8510d 60%,#9c2f00)"));
    add("stripes", "Rayures", grad("repeating-linear-gradient(45deg,$ 0 8px,#fff 8px 16px)"));
    add("split", "Bicolore", grad("linear-gradient(180deg,#fff 50%,$ 50%)"));
    return { list: L, css: function (id, color, k, c2) {
      if (!F[id]) return null;
      var st = F[id](color || "#e8510d"); k = (k == null ? 100 : k) / 100;
      if (st.backgroundImage && c2) st.backgroundImage = st.backgroundImage.replace(/#fff\b/g, c2);
      ["textShadow", "webkitTextStroke"].forEach(function (p) { if (st[p]) st[p] = st[p].replace(/(-?[\d.]+)em/g, function (m, v) { return (v * k).toFixed(3) + "em"; }); });
      return st;
    } };
  })();
module.exports = TFX;
