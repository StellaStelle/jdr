'use strict';

const $ = (s) => document.querySelector(s);
const LARGEUR = 1000; // largeur d'une partie de carte, en unités « monde »

const DIRS = {
  haut:   { dx: 0,  dy: -1, fleche: '▲', texte: 'en haut' },
  bas:    { dx: 0,  dy: 1,  fleche: '▼', texte: 'en bas' },
  gauche: { dx: -1, dy: 0,  fleche: '◀', texte: 'à gauche' },
  droite: { dx: 1,  dy: 0,  fleche: '▶', texte: 'à droite' },
};

// Icônes fournies (dessins maison)
const svg = (contenu) => 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" stroke="#160c06" stroke-width="4" stroke-linejoin="round">' +
  contenu + '</svg>');

const PRESETS = [
  { id: 'crane', nom: 'Crâne', src: svg(
    '<path fill="#eee6d0" d="M50 8C25 8 11 25 11 46c0 14 7 22 17 27v17h44V73c10-5 17-13 17-27C89 25 75 8 50 8z"/>' +
    '<circle cx="33" cy="48" r="11" fill="#160c06"/><circle cx="67" cy="48" r="11" fill="#160c06"/>' +
    '<path fill="#160c06" d="M50 58l-7 13h14z"/><path d="M41 78v12M50 78v12M59 78v12"/>') },
  { id: 'coffre', nom: 'Coffre', src: svg(
    '<path fill="#8a5a2c" d="M8 48V38q0-22 42-22t42 22v10z"/><path fill="#74481f" d="M8 48h84v38H8z"/>' +
    '<path fill="none" stroke="#d9b05c" stroke-width="7" d="M25 21v64M75 21v64M10 48h80"/>' +
    '<rect x="39" y="40" width="22" height="24" rx="3" fill="#f0d28a"/><circle cx="50" cy="51" r="4" fill="#160c06"/>') },
  { id: 'feu', nom: 'Feu', src: svg(
    '<path fill="#d62f14" d="M50 4c4 20 33 28 33 58 0 20-15 33-33 33S17 82 17 63c0-13 7-22 14-29 1 9 5 13 9 15C35 30 45 18 50 4z"/>' +
    '<path fill="#ffb21c" stroke="none" d="M52 42c2 14 18 19 18 33 0 11-9 17-19 17s-19-7-19-18c0-9 7-14 11-20 1 6 3 8 6 9-3-9 0-16 3-21z"/>') },
  { id: 'poison', nom: 'Poison', src: svg(
    '<path fill="#6fce3a" d="M50 5C38 28 18 45 18 64a32 31 0 0 0 64 0C82 45 62 28 50 5z"/>' +
    '<g fill="#d8ffc0" stroke="none"><circle cx="39" cy="62" r="9"/><circle cx="62" cy="74" r="6"/><circle cx="60" cy="52" r="4"/></g>') },
  { id: 'paralysie', nom: 'Paralysie', src: svg(
    '<path fill="#ffd60a" d="M58 4L18 57h24L34 96l48-58H55L70 4z"/>') },
];

const etatVide = () => ({
  cellule: null,        // { w, h } fixé par la première image
  tuiles: {},           // "x,y" -> id d'image
  courante: '0,0',
  pions: [],            // modèles : { id, nom, type, img, contenu }
  poses: [],            // sur la carte : { id, pion | icone, u, v, taille, effets }
  icones: [],           // icônes importées : { id, nom, img }
  fiches: [],           // { id, nom, img }
  fiche: null,
  traits: [],           // dessins : { couleur, epaisseur, points: [[u, v], …] }
});

let etat = etatVide();
const camera = { x: 500, y: 350, z: 1 };
const images = new Map(); // id -> { blob, url }
let choisi = null;        // id du pion posé sélectionné
let ensemble = false;     // vue « toute la carte »
let crayon = false;
let couleur = '#111111';

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const cle = (x, y) => `${x},${y}`;
const coords = (k) => k.split(',').map(Number);
const urlDe = (id) => images.get(id)?.url ?? '';

function iconeDe(id) {
  const preset = PRESETS.find((i) => i.id === id);
  if (preset) return preset;
  const perso = etat.icones.find((i) => i.id === id);
  return perso && { ...perso, src: urlDe(perso.img) };
}

/* Les anciens jetons coffre deviennent des icônes (le contenu noté est gardé) */
function migrer(partie) {
  for (const pion of partie.pions.filter((p) => p.type === 'coffre')) {
    let icone = 'coffre';
    if (pion.img) {
      icone = pion.id;
      partie.icones.push({ id: pion.id, nom: pion.nom, img: pion.img });
    }
    partie.poses = partie.poses.map((p) => (p.pion === pion.id
      ? { id: p.id, icone, u: p.u, v: p.v, taille: p.taille, note: pion.contenu }
      : p));
  }
  partie.pions = partie.pions.filter((p) => p.type !== 'coffre');
  return partie;
}

/* ---------- Sauvegarde dans le navigateur (IndexedDB) ---------- */
let base = null;

function ouvrirBase() {
  return new Promise((ok, non) => {
    const r = indexedDB.open('jdr-table', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('images');
      r.result.createObjectStore('partie');
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => non(r.error);
  });
}

function ecrire(magasin, action) {
  if (!base) return;
  const t = base.transaction(magasin, 'readwrite');
  action(t.objectStore(magasin));
  t.onerror = t.onabort = () => dire("Sauvegarde impossible (espace plein ?). Exporte ta partie.");
}

function lire(magasin, methode, arg) {
  return new Promise((ok, non) => {
    const r = base.transaction(magasin).objectStore(magasin)[methode](arg);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => non(r.error);
  });
}

const sauver = () => ecrire('partie', (s) => s.put(etat, 'etat'));

function ajouterImage(blob, id = uid()) {
  images.set(id, { blob, url: URL.createObjectURL(blob) });
  ecrire('images', (s) => s.put(blob, id));
  return id;
}

/* Supprime les images qui ne servent plus */
function nettoyer() {
  const utiles = new Set([
    ...Object.values(etat.tuiles),
    ...etat.pions.map((p) => p.img),
    ...etat.icones.map((i) => i.img),
    ...etat.fiches.map((f) => f.img),
  ]);
  for (const [id, image] of images) {
    if (utiles.has(id)) continue;
    URL.revokeObjectURL(image.url);
    images.delete(id);
    ecrire('images', (s) => s.delete(id));
  }
}

/* ---------- Messages et fichiers ---------- */
let minuteur;
function dire(texte) {
  $('#message').textContent = texte;
  clearTimeout(minuteur);
  minuteur = setTimeout(() => { $('#message').textContent = ''; }, 4000);
}

let surImage = null;
function choisirImage(suite) {
  surImage = suite;
  $('#fichier-image').value = '';
  $('#fichier-image').click();
}

$('#fichier-image').addEventListener('change', async (e) => {
  const fichier = e.target.files[0];
  if (!fichier) return;
  try {
    const bitmap = await createImageBitmap(fichier).catch(() => chargerImage(fichier));
    surImage(fichier, bitmap);
  } catch {
    dire("Ce fichier n'est pas une image lisible. Essaie un PNG ou un JPG.");
  }
});

function chargerImage(blob) {
  return new Promise((ok, non) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); ok(img); };
    img.onerror = () => { URL.revokeObjectURL(url); non(new Error('image')); };
    img.src = url;
  });
}

/* ---------- Carte ---------- */
function importerTuile(k) {
  choisirImage((fichier, bitmap) => {
    if (!etat.cellule) {
      etat.cellule = { w: LARGEUR, h: Math.round(LARGEUR * bitmap.height / bitmap.width) };
    }
    etat.tuiles[k] = ajouterImage(fichier);
    nettoyer();
    allerA(k);
  });
}

function centreDe(k) {
  const [x, y] = coords(k);
  const { w, h } = etat.cellule;
  return { x: (x + .5) * w, y: (y + .5) * h };
}

function cadrer(largeur, hauteur) {
  const vue = $('#vue');
  return Math.min(vue.clientWidth / largeur, vue.clientHeight / hauteur) * .96;
}

function allerA(k, anime = true) {
  etat.courante = k;
  ensemble = false;
  choisi = null;
  if (etat.cellule) {
    Object.assign(camera, centreDe(k), { z: cadrer(etat.cellule.w, etat.cellule.h) });
  }
  sauver();
  dessiner();
  placerCamera(anime);
}

function voirEnsemble() {
  if (ensemble) return allerA(etat.courante);
  const { w, h } = etat.cellule;
  const pos = Object.keys(etat.tuiles).map(coords);
  const xs = pos.map((p) => p[0]), ys = pos.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs) + 1;
  const y0 = Math.min(...ys), y1 = Math.max(...ys) + 1;
  Object.assign(camera, {
    x: (x0 + x1) / 2 * w,
    y: (y0 + y1) / 2 * h,
    z: cadrer((x1 - x0) * w, (y1 - y0) * h),
  });
  ensemble = true;
  dessinerCommandes();
  placerCamera(true);
}

function placerCamera(anime = false) {
  const vue = $('#vue'), monde = $('#monde');
  monde.classList.toggle('glisse', anime);
  const x = vue.clientWidth / 2 - camera.x * camera.z;
  const y = vue.clientHeight / 2 - camera.y * camera.z;
  monde.style.transform = `translate(${x}px, ${y}px) scale(${camera.z})`;
}

/* Après un déplacement libre, la partie courante est celle au centre de l'écran */
function suivreCamera() {
  if (!etat.cellule) return;
  const quittaitEnsemble = ensemble;
  ensemble = false;
  const k = cle(Math.floor(camera.x / etat.cellule.w), Math.floor(camera.y / etat.cellule.h));
  if (etat.tuiles[k] && k !== etat.courante) {
    etat.courante = k;
    sauver();
    dessinerCommandes();
  } else if (quittaitEnsemble) {
    dessinerCommandes();
  }
}

function zoomer(facteur, ecranX, ecranY) {
  if (!etat.cellule) return;
  const vue = $('#vue').getBoundingClientRect();
  const dx = (ecranX ?? vue.left + vue.width / 2) - vue.left - vue.width / 2;
  const dy = (ecranY ?? vue.top + vue.height / 2) - vue.top - vue.height / 2;
  const z = Math.min(8, Math.max(.05, camera.z * facteur));
  camera.x += dx / camera.z - dx / z;
  camera.y += dy / camera.z - dy / z;
  camera.z = z;
  placerCamera();
  suivreCamera();
}

function retirerTuile() {
  if (!confirm('Retirer cette partie de la carte et les pions posés dessus ?')) return;
  const k = etat.courante;
  delete etat.tuiles[k];
  etat.poses = etat.poses.filter((p) => cle(Math.floor(p.u), Math.floor(p.v)) !== k);
  etat.traits = etat.traits.flatMap((t) => couperTrait(t, k));
  const reste = Object.keys(etat.tuiles);
  if (!reste.length) {
    etat.cellule = null;
    etat.poses = [];
    etat.traits = [];
    etat.courante = '0,0';
  }
  nettoyer();
  // Revenir sur la partie la plus proche
  const [x, y] = coords(k);
  const distance = (c) => { const [a, b] = coords(c); return Math.abs(a - x) + Math.abs(b - y); };
  reste.sort((a, b) => distance(a) - distance(b));
  allerA(reste[0] ?? '0,0');
}

/* ---------- Affichage ---------- */
function dessiner() {
  const monde = $('#monde');
  monde.textContent = '';
  if (etat.cellule) {
    const { w, h } = etat.cellule;
    for (const [k, id] of Object.entries(etat.tuiles)) {
      const [x, y] = coords(k);
      const tuile = document.createElement('div');
      tuile.className = 'tuile';
      tuile.style.cssText = `left:${x * w}px;top:${y * h}px;width:${w}px;height:${h}px`;
      const img = document.createElement('img');
      img.src = urlDe(id);
      img.alt = '';
      img.draggable = false;
      tuile.append(img);
      monde.append(tuile);
    }
    monde.append(coucheDessin());
    for (const pose of etat.poses) monde.append(elementPose(pose));
  }
  dessinerCommandes();
  dessinerSelection();
}

function bouton(texte, action, classe) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = texte;
  if (classe) b.className = classe;
  b.addEventListener('click', action);
  return b;
}

function dessinerCommandes() {
  const carte = Boolean(etat.cellule);
  $('#vide').hidden = carte;
  $('#outils').hidden = !carte;
  $('#crayon').hidden = !carte;
  $('#btn-ensemble').textContent = ensemble ? 'Revenir à la partie' : 'Toute la carte';
  const [x, y] = coords(etat.courante);

  for (const bord of document.querySelectorAll('.bord')) {
    bord.textContent = '';
    if (!carte || ensemble) continue;
    const d = DIRS[bord.dataset.dir];
    const k = cle(x + d.dx, y + d.dy);
    const existe = Boolean(etat.tuiles[k]);
    const b = existe
      ? bouton(d.fleche, () => allerA(k))
      : bouton('+', () => importerTuile(k), 'ajout');
    b.title = existe ? `Aller ${d.texte}` : `Ajouter une image ${d.texte}`;
    b.setAttribute('aria-label', b.title);
    bord.append(b);
  }

  const plan = $('#plan');
  const pos = Object.keys(etat.tuiles).map(coords);
  plan.hidden = pos.length < 2;
  plan.textContent = '';
  if (plan.hidden) return;
  const x0 = Math.min(...pos.map((p) => p[0]));
  const y0 = Math.min(...pos.map((p) => p[1]));
  for (const [a, b] of pos) {
    const k = cle(a, b);
    const c = bouton('', () => allerA(k));
    c.style.gridColumn = a - x0 + 1;
    c.style.gridRow = b - y0 + 1;
    c.setAttribute('aria-label', `Partie colonne ${a - x0 + 1}, ligne ${b - y0 + 1}`);
    c.setAttribute('aria-current', k === etat.courante);
    plan.append(c);
  }
}

/* ---------- Pions posés ---------- */
const modele = (id) => etat.pions.find((p) => p.id === id);

function jeton(pion) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'jeton';
  b.dataset.type = pion.type;
  b.style.backgroundImage = `url("${urlDe(pion.img)}")`;
  b.title = pion.nom;
  b.setAttribute('aria-label', pion.nom);
  return b;
}

function boutonIcone(icone) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'icone';
  b.style.backgroundImage = `url("${icone.src}")`;
  b.title = icone.nom;
  b.setAttribute('aria-label', icone.nom);
  return b;
}

function styliserPose(el, pose) {
  const { w, h } = etat.cellule;
  const d = pose.taille * w;
  Object.assign(el.style, {
    left: `${pose.u * w - d / 2}px`,
    top: `${pose.v * h - d / 2}px`,
    width: `${d}px`,
    height: `${d}px`,
    fontSize: `${d}px`,
  });
}

/* Les icônes accrochées à un jeton : potency | icône | count */
function remplirEtats(el, pose) {
  el.querySelector('.etats')?.remove();
  const rangee = document.createElement('span');
  rangee.className = 'etats';
  const lus = [];
  for (const effet of pose.effets ?? []) {
    const icone = iconeDe(effet.icone);
    if (!icone) continue;
    const bloc = document.createElement('span');
    bloc.className = 'etat';
    const potency = document.createElement('b');
    potency.textContent = effet.potency;
    const img = document.createElement('img');
    img.src = icone.src;
    img.alt = '';
    img.draggable = false;
    const count = document.createElement('b');
    count.textContent = effet.count;
    bloc.append(potency, img, count);
    rangee.append(bloc);
    lus.push(`${icone.nom} potency ${effet.potency || '–'} count ${effet.count || '–'}`);
  }
  el.append(rangee);
  const nom = modele(pose.pion).nom;
  el.setAttribute('aria-label', [nom, ...lus].join(', '));
}

function elementPose(pose) {
  const libre = Boolean(pose.icone);
  const el = libre ? boutonIcone(iconeDe(pose.icone)) : jeton(modele(pose.pion));
  el.classList.add('pion');
  el.classList.toggle('libre', libre);
  el.classList.toggle('choisi', pose.id === choisi);
  el.dataset.id = pose.id;
  styliserPose(el, pose);
  if (!libre) remplirEtats(el, pose);
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectionner(pose.id); }
    if (e.key === 'Delete') enleverPose(pose.id);
  });
  return el;
}

function selectionner(id) {
  choisi = id;
  for (const el of document.querySelectorAll('.pion')) {
    el.classList.toggle('choisi', el.dataset.id === id);
  }
  dessinerSelection();
}

function enleverPose(id) {
  etat.poses = etat.poses.filter((p) => p.id !== id);
  choisi = null;
  sauver();
  dessiner();
}

/* Accrocher une icône à un jeton */
function attacher(pose, iconeId) {
  pose.effets ??= [];
  if (!pose.effets.some((e) => e.icone === iconeId)) {
    pose.effets.push({ icone: iconeId, potency: '', count: '' });
  }
  choisi = pose.id;
  sauver();
  dessiner();
}

function ligneEffet(pose, effet) {
  const icone = iconeDe(effet.icone);
  const ligne = document.createElement('div');
  ligne.className = 'effet';
  const img = document.createElement('img');
  img.src = icone.src;
  img.alt = icone.nom;
  img.title = icone.nom;
  ligne.append(img);
  for (const [champ, titre] of [['potency', 'Potency'], ['count', 'Count']]) {
    const label = document.createElement('label');
    label.textContent = titre;
    const saisie = document.createElement('input');
    saisie.type = 'text';
    saisie.inputMode = 'numeric';
    saisie.maxLength = 3;
    saisie.value = effet[champ];
    saisie.addEventListener('input', () => {
      effet[champ] = saisie.value = saisie.value.replace(/\D/g, '');
      sauver();
      const el = document.querySelector(`.pion[data-id="${CSS.escape(pose.id)}"]`);
      if (el) remplirEtats(el, pose);
    });
    label.append(saisie);
    ligne.append(label);
  }
  const oter = bouton('✕', () => {
    pose.effets = pose.effets.filter((e) => e !== effet);
    sauver();
    dessiner();
  });
  oter.setAttribute('aria-label', `Retirer ${icone.nom}`);
  ligne.append(oter);
  return ligne;
}

function dessinerSelection() {
  const boite = $('#selection');
  const pose = etat.poses.find((p) => p.id === choisi);
  boite.hidden = !pose;
  boite.textContent = '';
  if (!pose) return;
  const libre = Boolean(pose.icone);
  const titre = document.createElement('h2');
  titre.textContent = libre ? iconeDe(pose.icone).nom : modele(pose.pion).nom;
  boite.append(titre);

  if (libre && pose.note) {
    const note = document.createElement('p');
    note.textContent = pose.note;
    boite.append(note);
  }
  if (!libre) {
    for (const effet of pose.effets ?? []) {
      if (iconeDe(effet.icone)) boite.append(ligneEffet(pose, effet));
    }
    const aide = document.createElement('p');
    aide.className = 'aide';
    aide.textContent = 'Clique sur une icône en bas pour l\'ajouter à ce jeton.';
    boite.append(aide);
  }

  const actions = document.createElement('div');
  const retoucher = (changer) => () => { changer(); sauver(); dessiner(); };
  actions.append(
    bouton('Plus petit', retoucher(() => { pose.taille = Math.max(.02, pose.taille / 1.25); })),
    bouton('Plus grand', retoucher(() => { pose.taille = Math.min(.5, pose.taille * 1.25); })),
    bouton('Enlever de la carte', () => enleverPose(pose.id)),
    bouton('Fermer', () => selectionner(null)),
  );
  boite.append(actions);
}

/* Le jeton (pas une icône libre) qui se trouve sous un point de l'écran */
function jetonSous(x, y) {
  const el = document.elementsFromPoint(x, y)
    .map((e) => e.closest('.pion:not(.libre)'))
    .find(Boolean);
  return el && etat.poses.find((p) => p.id === el.dataset.id);
}

/* Poser un pion ou une icône à un endroit de l'écran (ou au centre) */
function poser(quoi, ecranX, ecranY) {
  if (!etat.cellule) return dire('Importe d\'abord une carte pour y poser tes pions.');
  const { w, h } = etat.cellule;
  let u, v;
  if (ecranX === undefined) {
    let { x, y } = camera;
    const occupe = () => etat.poses.some((p) => Math.hypot(p.u * w - x, p.v * h - y) < w * .03);
    while (occupe()) x += w * .08;
    [u, v] = [x / w, y / h];
  } else {
    [u, v] = pointCarte(ecranX, ecranY);
  }
  if (!etat.tuiles[cle(Math.floor(u), Math.floor(v))]) {
    return dire('Pose-le sur une partie de la carte.');
  }
  etat.poses.push({ id: uid(), ...quoi, u, v, taille: quoi.icone ? .06 : .08 });
  choisi = null;
  sauver();
  dessiner();
}

/* ---------- Gestes sur la carte : déplacer, zoomer, bouger un pion ---------- */
const doigts = new Map();
let geste = null;

$('#vue').addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !etat.cellule || e.target.closest('#vide')) return;
  e.preventDefault(); // pas de sélection ni de glisser natif pendant le geste
  getSelection().removeAllRanges();
  $('#vue').setPointerCapture(e.pointerId);
  doigts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  $('#monde').classList.remove('glisse');
  const el = crayon ? null : e.target.closest('.pion');
  if (doigts.size === 1 && crayon) {
    geste = commencerTrait(e);
  } else if (doigts.size === 1) {
    geste = { el, pose: el && etat.poses.find((p) => p.id === el.dataset.id), x: e.clientX, y: e.clientY, bouge: false };
    $('#vue').classList.add('saisie');
  } else if (geste) {
    if (geste.trait) annulerTrait(geste.trait); // deux doigts : pas un dessin
    geste.trait = null;
    geste.pose = null; // deux doigts : on zoome
    geste.bouge = true;
  }
});

$('#vue').addEventListener('pointermove', (e) => {
  const avant = doigts.get(e.pointerId);
  if (!avant || !geste) return;
  const apres = { x: e.clientX, y: e.clientY };

  if (doigts.size === 2) {
    const autre = [...doigts].find(([id]) => id !== e.pointerId)[1];
    const d0 = Math.hypot(avant.x - autre.x, avant.y - autre.y);
    const d1 = Math.hypot(apres.x - autre.x, apres.y - autre.y);
    doigts.set(e.pointerId, apres);
    if (d0) zoomer(d1 / d0, (apres.x + autre.x) / 2, (apres.y + autre.y) / 2);
    return;
  }

  if (geste.trait) {
    doigts.set(e.pointerId, apres);
    geste.trait.points.push(pointCarte(apres.x, apres.y));
    geste.chemin.setAttribute('d', tracer(geste.trait));
    return;
  }

  if (!geste.bouge && Math.hypot(apres.x - geste.x, apres.y - geste.y) < 5) return;
  geste.bouge = true;
  const dx = (apres.x - avant.x) / camera.z;
  const dy = (apres.y - avant.y) / camera.z;
  doigts.set(e.pointerId, apres);
  if (geste.pose) {
    geste.pose.u += dx / etat.cellule.w;
    geste.pose.v += dy / etat.cellule.h;
    styliserPose(geste.el, geste.pose);
  } else {
    camera.x -= dx;
    camera.y -= dy;
    placerCamera();
    suivreCamera();
  }
});

function finGeste(e) {
  if (!doigts.delete(e.pointerId) || doigts.size) return;
  $('#vue').classList.remove('saisie');
  if (geste?.trait) {
    sauver();
  } else if (geste?.pose) {
    const cible = geste.bouge && geste.pose.icone && e.type === 'pointerup' && jetonSous(e.clientX, e.clientY);
    if (cible) {
      const { id, icone } = geste.pose;
      etat.poses = etat.poses.filter((p) => p.id !== id);
      attacher(cible, icone);
    } else if (geste.bouge) sauver();
    else selectionner(geste.pose.id);
  } else if (geste && !geste.bouge) {
    selectionner(null);
  }
  geste = null;
}
$('#vue').addEventListener('pointerup', finGeste);
$('#vue').addEventListener('pointercancel', finGeste);
$('#vue').addEventListener('wheel', (e) => {
  e.preventDefault();
  $('#monde').classList.remove('glisse');
  zoomer(Math.exp(-e.deltaY * .0015), e.clientX, e.clientY);
}, { passive: false });

/* ---------- Crayon ---------- */
const COULEURS = {
  Noir: '#111111', Blanc: '#ffffff', Gris: '#8c8c8c',
  Bleu: '#1f6fe0', Rouge: '#d62828', Jaune: '#ffd60a',
  Vert: '#2a9d3f', Orange: '#f77f00', Mauve: '#9d4edd',
};

/* Position à l'écran -> position sur la carte (en parties) */
function pointCarte(ecranX, ecranY) {
  const r = $('#vue').getBoundingClientRect();
  const x = camera.x + (ecranX - r.left - r.width / 2) / camera.z;
  const y = camera.y + (ecranY - r.top - r.height / 2) / camera.z;
  return [x / etat.cellule.w, y / etat.cellule.h];
}

function tracer(trait) {
  const { w, h } = etat.cellule;
  const p = trait.points.map(([u, v]) => `${(u * w).toFixed(1)} ${(v * h).toFixed(1)}`);
  return `M${p[0]}L${p.join(' ')}`;
}

function cheminDe(trait) {
  const c = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  c.setAttribute('d', tracer(trait));
  c.setAttribute('stroke', trait.couleur);
  c.setAttribute('stroke-width', trait.epaisseur);
  return c;
}

function coucheDessin() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.classList.add('dessin');
  svg.append(...etat.traits.map(cheminDe));
  return svg;
}

function commencerTrait(e) {
  // Épaisseur constante à l'écran au moment où l'on dessine
  const trait = { couleur, epaisseur: 5 / camera.z, points: [pointCarte(e.clientX, e.clientY)] };
  etat.traits.push(trait);
  const chemin = cheminDe(trait);
  $('.dessin').append(chemin);
  return { trait, chemin };
}

function annulerTrait(trait = etat.traits.at(-1)) {
  if (!trait) return;
  etat.traits = etat.traits.filter((t) => t !== trait);
  sauver();
  dessiner();
}

/* Garde les morceaux d'un trait situés hors de la partie k */
function couperTrait(trait, k) {
  const morceaux = [[]];
  for (const [u, v] of trait.points) {
    if (cle(Math.floor(u), Math.floor(v)) === k) morceaux.push([]);
    else morceaux.at(-1).push([u, v]);
  }
  return morceaux.filter((points) => points.length).map((points) => ({ ...trait, points }));
}

function activerCrayon(actif) {
  crayon = actif;
  $('#btn-crayon').setAttribute('aria-pressed', actif);
  $('#palette').hidden = !actif;
  $('#vue').classList.toggle('dessine', actif);
  if (actif) selectionner(null);
}

for (const [nom, valeur] of Object.entries(COULEURS)) {
  const b = bouton('', () => {
    couleur = valeur;
    for (const autre of $('#couleurs').children) autre.setAttribute('aria-pressed', autre === b);
  });
  b.style.background = valeur;
  b.title = nom;
  b.setAttribute('aria-label', nom);
  b.setAttribute('aria-pressed', valeur === couleur);
  $('#couleurs').append(b);
}
$('#btn-crayon').addEventListener('click', () => activerCrayon(!crayon));
$('#btn-annuler-trait').addEventListener('click', () => annulerTrait());
$('#btn-effacer').addEventListener('click', () => {
  if (!etat.traits.length || !confirm('Effacer tous les dessins de la carte ?')) return;
  etat.traits = [];
  sauver();
  dessiner();
});

/* ---------- Réserve de pions ---------- */
function dessinerReserve() {
  const liste = $('#liste-pions');
  liste.textContent = '';
  $('#aide-reserve').hidden = etat.pions.length > 0;
  for (const pion of etat.pions) {
    const li = document.createElement('li');
    const j = jeton(pion);
    brancher(j, () => jeton(pion),
      () => poser({ pion: pion.id }),
      (x, y) => poser({ pion: pion.id }, x, y));
    const nom = bouton(pion.nom, () => ouvrirAtelier(pion), 'nom');
    nom.title = `Modifier ${pion.nom}`;
    li.append(j, nom);
    liste.append(li);
  }
}

/* Un élément de la réserve : clic, ou glisser jusqu'à la carte */
function brancher(el, copie, auClic, auDepot) {
  el.addEventListener('click', (e) => { if (e.detail === 0) auClic(); }); // clavier
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const depart = { x: e.clientX, y: e.clientY };
    let fantome = null;
    const bouger = (ev) => {
      if (!fantome && Math.hypot(ev.clientX - depart.x, ev.clientY - depart.y) < 8) return;
      if (!fantome) {
        fantome = copie();
        fantome.classList.add('fantome');
        document.body.append(fantome);
      }
      fantome.style.left = `${ev.clientX}px`;
      fantome.style.top = `${ev.clientY}px`;
    };
    const finir = (ev) => {
      removeEventListener('pointermove', bouger);
      removeEventListener('pointerup', finir);
      removeEventListener('pointercancel', finir);
      fantome?.remove();
      if (ev.type === 'pointercancel') return;
      if (!fantome) return auClic();
      if (document.elementFromPoint(ev.clientX, ev.clientY)?.closest('#vue')) {
        auDepot(ev.clientX, ev.clientY);
      }
    };
    addEventListener('pointermove', bouger);
    addEventListener('pointerup', finir);
    addEventListener('pointercancel', finir);
  });
}

/* ---------- Icônes ---------- */
function dessinerIcones() {
  const liste = $('#liste-icones');
  liste.textContent = '';
  for (const { id } of [...PRESETS, ...etat.icones]) {
    const icone = iconeDe(id);
    const li = document.createElement('li');
    const b = boutonIcone(icone);
    brancher(b, () => boutonIcone(icone),
      () => {
        const pose = etat.poses.find((p) => p.id === choisi && p.pion);
        if (pose) attacher(pose, id);
        else poser({ icone: id });
      },
      (x, y) => {
        const cible = jetonSous(x, y);
        if (cible) attacher(cible, id);
        else poser({ icone: id }, x, y);
      });
    const nom = document.createElement('span');
    nom.textContent = icone.nom;
    li.append(b, nom);
    if (etat.icones.some((i) => i.id === id)) {
      const oter = bouton('✕', () => supprimerIcone(id), 'oter');
      oter.setAttribute('aria-label', `Supprimer l'icône ${icone.nom}`);
      li.append(oter);
    }
    liste.append(li);
  }
}

function supprimerIcone(id) {
  if (!confirm(`Supprimer l'icône « ${iconeDe(id).nom} » de la réserve, de la carte et des jetons ?`)) return;
  etat.icones = etat.icones.filter((i) => i.id !== id);
  etat.poses = etat.poses.filter((p) => p.icone !== id);
  for (const p of etat.poses) {
    if (p.effets) p.effets = p.effets.filter((e) => e.icone !== id);
  }
  choisi = null;
  nettoyer();
  sauver();
  dessinerIcones();
  dessiner();
}

/* Une image importée devient une icône (réduite, transparence conservée) */
$('#btn-icone').addEventListener('click', () => choisirImage(async (fichier, bitmap) => {
  const k = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bitmap.width * k));
  c.height = Math.max(1, Math.round(bitmap.height * k));
  c.getContext('2d').drawImage(bitmap, 0, 0, c.width, c.height);
  const blob = await new Promise((ok) => c.toBlob(ok, 'image/png'));
  const nom = fichier.name.replace(/\.[^.]+$/, '').slice(0, 24) || 'Icône';
  etat.icones.push({ id: uid(), nom, img: ajouterImage(blob) });
  sauver();
  dessinerIcones();
}));

/* ---------- Atelier : créer et recadrer un pion ---------- */
const toile = $('#toile');
const ctx = toile.getContext('2d');
let brouillon = null; // { pion, type, source, x, y, zoom }

function ouvrirAtelier(pion = null) {
  brouillon = { pion, source: null, x: 0, y: 0, zoom: 1 };
  $('#atelier-titre').textContent = pion ? 'Modifier le pion' : 'Créer un pion';
  $('#btn-supprimer-pion').hidden = !pion;
  $('#pion-nom').value = pion?.nom ?? '';
  $('#atelier-erreur').textContent = '';
  $('#zoom').value = 1;
  document.querySelector(`[name="type"][value="${pion?.type ?? 'perso'}"]`).checked = true;
  dessinerToile();
  // Image actuelle affichée en aperçu
  if (pion) {
    const apercu = new Image();
    const session = brouillon;
    apercu.onload = () => { if (brouillon === session && !session.source) dessinerToile(apercu); };
    apercu.src = urlDe(pion.img);
  }
  $('#atelier').showModal();
}

/* Dessine l'image recadrée ; le voile autour du cercle n'est que pour l'aperçu */
function dessinerToile(apercu) {
  const T = toile.width;
  ctx.clearRect(0, 0, T, T);
  const source = brouillon.source ?? apercu;
  if (source) {
    const echelle = Math.max(T / (source.width || T), T / (source.height || T)) * brouillon.zoom;
    const w = (source.width || T) * echelle, h = (source.height || T) * echelle;
    // L'image couvre toujours tout le cercle
    brouillon.x = Math.max((T - w) / 2, Math.min((w - T) / 2, brouillon.x));
    brouillon.y = Math.max((T - h) / 2, Math.min((h - T) / 2, brouillon.y));
    ctx.drawImage(source, (T - w) / 2 + brouillon.x, (T - h) / 2 + brouillon.y, w, h);
  }
  ctx.fillStyle = 'rgba(15, 8, 3, .65)';
  ctx.beginPath();
  ctx.rect(0, 0, T, T);
  ctx.arc(T / 2, T / 2, T / 2 - 2, 0, Math.PI * 2, true);
  ctx.fill();
  ctx.strokeStyle = '#c79d4e';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(T / 2, T / 2, T / 2 - 2, 0, Math.PI * 2);
  ctx.stroke();
}

/* Image finale du pion : exactement ce qui est dans le cercle */
function decouper() {
  const T = toile.width, SORTIE = 384;
  const c = document.createElement('canvas');
  c.width = c.height = SORTIE;
  const g = c.getContext('2d');
  const s = brouillon.source;
  const echelle = Math.max(T / s.width, T / s.height) * brouillon.zoom;
  const w = s.width * echelle, h = s.height * echelle;
  const k = SORTIE / T;
  g.drawImage(s, ((T - w) / 2 + brouillon.x) * k, ((T - h) / 2 + brouillon.y) * k, w * k, h * k);
  return new Promise((ok) => c.toBlob(ok, 'image/png'));
}

$('#btn-image-pion').addEventListener('click', () => choisirImage((_, bitmap) => {
  Object.assign(brouillon, { source: bitmap, x: 0, y: 0, zoom: 1 });
  $('#zoom').value = 1;
  $('#atelier-erreur').textContent = '';
  dessinerToile();
}));

$('#zoom').addEventListener('input', (e) => {
  if (!brouillon.source) return;
  const z = Number(e.target.value);
  brouillon.x *= z / brouillon.zoom;
  brouillon.y *= z / brouillon.zoom;
  brouillon.zoom = z;
  dessinerToile();
});

toile.addEventListener('wheel', (e) => {
  e.preventDefault();
  $('#zoom').value = Number($('#zoom').value) - e.deltaY * .002;
  $('#zoom').dispatchEvent(new Event('input'));
}, { passive: false });

function deplacerImage(dx, dy) {
  if (!brouillon.source) return;
  brouillon.x += dx;
  brouillon.y += dy;
  dessinerToile();
}

let prise = null;
toile.addEventListener('pointerdown', (e) => {
  toile.setPointerCapture(e.pointerId);
  prise = { x: e.clientX, y: e.clientY };
});
toile.addEventListener('pointermove', (e) => {
  if (!prise) return;
  const k = toile.width / toile.clientWidth;
  deplacerImage((e.clientX - prise.x) * k, (e.clientY - prise.y) * k);
  prise = { x: e.clientX, y: e.clientY };
});
toile.addEventListener('pointerup', () => { prise = null; });
toile.addEventListener('pointercancel', () => { prise = null; });
toile.addEventListener('keydown', (e) => {
  const pas = { ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] }[e.key];
  if (pas) { e.preventDefault(); deplacerImage(...pas); }
});

$('#form-pion').addEventListener('submit', async (e) => {
  e.preventDefault();
  const b = brouillon;
  if (!b.source && !b.pion) {
    $('#atelier-erreur').textContent = 'Importe une image pour ce pion.';
    return;
  }
  const type = document.querySelector('[name="type"]:checked').value;
  const parDefaut = { perso: 'Personnage', ennemi: 'Ennemi', pnj: 'PNJ' }[type];
  const pion = b.pion ?? { id: uid(), img: null };
  if (b.source) pion.img = ajouterImage(await decouper());
  Object.assign(pion, {
    type,
    nom: $('#pion-nom').value.trim() || parDefaut,
  });
  if (!b.pion) etat.pions.push(pion);
  $('#atelier').close();
  nettoyer();
  sauver();
  dessinerReserve();
  dessiner();
});

$('#btn-supprimer-pion').addEventListener('click', () => {
  const { pion } = brouillon;
  if (!confirm(`Supprimer « ${pion.nom} » de la réserve et de la carte ?`)) return;
  etat.pions = etat.pions.filter((p) => p !== pion);
  etat.poses = etat.poses.filter((p) => p.pion !== pion.id);
  $('#atelier').close();
  choisi = null;
  nettoyer();
  sauver();
  dessinerReserve();
  dessiner();
});

/* ---------- Fiche ennemi ---------- */
const ficheCourante = () => etat.fiches.find((f) => f.id === etat.fiche);

function ouvrirFiche(ouverte) {
  $('#fiche').hidden = !ouverte;
  $('#btn-fiche').setAttribute('aria-expanded', ouverte);
}

function dessinerFiches() {
  const liste = $('#liste-fiches');
  liste.textContent = '';
  for (const f of etat.fiches) {
    const li = document.createElement('li');
    const b = bouton('', () => { etat.fiche = f.id; sauver(); dessinerFiches(); });
    b.style.backgroundImage = `url("${urlDe(f.img)}")`;
    b.title = f.nom || 'Ennemi sans nom';
    b.setAttribute('aria-label', b.title);
    b.setAttribute('aria-current', f.id === etat.fiche);
    li.append(b);
    liste.append(li);
  }
  const f = ficheCourante();
  $('#fiche-detail').hidden = !f;
  $('#fiche-vide').hidden = Boolean(f);
  if (f) {
    $('#fiche-nom').value = f.nom;
    $('#fiche-image img').src = urlDe(f.img);
  }
}

$('#btn-fiche').addEventListener('click', () => ouvrirFiche($('#fiche').hidden));
$('#btn-fermer-fiche').addEventListener('click', () => ouvrirFiche(false));
$('#btn-fiche-image').addEventListener('click', () => choisirImage((fichier) => {
  const f = { id: uid(), nom: '', img: ajouterImage(fichier) };
  etat.fiches.push(f);
  etat.fiche = f.id;
  sauver();
  dessinerFiches();
}));
$('#fiche-nom').addEventListener('change', (e) => {
  ficheCourante().nom = e.target.value.trim();
  sauver();
  dessinerFiches();
});
$('#fiche-image').addEventListener('click', () => {
  $('#loupe img').src = $('#fiche-image img').src;
  $('#loupe').showModal();
});
$('#btn-fiche-retirer').addEventListener('click', () => {
  if (!confirm('Retirer cette fiche ?')) return;
  etat.fiches = etat.fiches.filter((f) => f.id !== etat.fiche);
  etat.fiche = etat.fiches[0]?.id ?? null;
  nettoyer();
  sauver();
  dessinerFiches();
});

/* ---------- Dés ---------- */
const DES = { // faces -> silhouette du dé
  4: '50,6 96,88 4,88',
  6: '14,14 86,14 86,86 14,86',
  8: '50,3 92,50 50,97 8,50',
  10: '50,3 95,42 50,97 5,42',
  12: '50,3 95,36 78,92 22,92 5,36',
  20: '50,3 91,26 91,74 50,97 9,74 9,26',
  100: '30,5 70,5 95,30 95,70 70,95 30,95 5,70 5,30',
};

/* Tirage équitable de 1 à n */
function tirer(n) {
  const limite = Math.floor(2 ** 32 / n) * n;
  const t = new Uint32Array(1);
  do crypto.getRandomValues(t); while (t[0] >= limite);
  return (t[0] % n) + 1;
}

const borner = (champ, min, max) => {
  const v = Math.min(max, Math.max(min, Math.round(Number(champ.value)) || min));
  champ.value = v;
  return v;
};

function lancer(faces) {
  const nb = borner($('#nb-des'), 1, 20);
  const jets = Array.from({ length: nb }, () => tirer(faces));
  const total = jets.reduce((a, b) => a + b, 0);
  const nom = `${nb}d${faces}`;
  $('#total').textContent = total;
  $('#detail').textContent = nb > 1 ? `${nom} : ${jets.join(' + ')}` : nom;
  // Relance l'animation
  $('#total').classList.remove('roule');
  void $('#total').offsetWidth;
  $('#total').classList.add('roule');
  const li = document.createElement('li');
  li.textContent = `${nom} : ${total}`;
  $('#historique').prepend(li);
  while ($('#historique').children.length > 5) $('#historique').lastChild.remove();
}

for (const [faces, points] of Object.entries(DES)) {
  const b = bouton('', () => lancer(Number(faces)));
  b.dataset.faces = faces;
  b.setAttribute('aria-label', `Lancer un d${faces}`);
  b.innerHTML = `<svg viewBox="0 0 100 100" aria-hidden="true"><polygon points="${points}"/></svg><span>d${faces}</span>`;
  $('#choix-des').append(b);
}

function ouvrirDes(ouvert) {
  $('#des').hidden = !ouvert;
  $('#btn-des').setAttribute('aria-expanded', ouvert);
}
$('#btn-des').addEventListener('click', () => ouvrirDes($('#des').hidden));
$('#btn-fermer-des').addEventListener('click', () => ouvrirDes(false));
$('#form-de').addEventListener('submit', (e) => {
  e.preventDefault();
  lancer(borner($('#faces'), 2, 1000));
});

/* ---------- Exporter / charger / recommencer ---------- */
const enTexte = (blob) => new Promise((ok, non) => {
  const r = new FileReader();
  r.onload = () => ok(r.result);
  r.onerror = () => non(r.error);
  r.readAsDataURL(blob);
});

$('#btn-sauver').addEventListener('click', async () => {
  const sortie = { format: 'jdr-table', etat, images: {} };
  for (const [id, { blob }] of images) sortie.images[id] = await enTexte(blob);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(sortie)], { type: 'application/json' }));
  a.download = `partie-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

$('#btn-charger').addEventListener('click', () => {
  $('#fichier-partie').value = '';
  $('#fichier-partie').click();
});

function remplacerPartie(nouvel) {
  etat = migrer(nouvel);
  nettoyer();
  sauver();
  dessinerReserve();
  dessinerIcones();
  dessinerFiches();
  allerA(etat.courante, false);
}

$('#fichier-partie').addEventListener('change', async (e) => {
  const fichier = e.target.files[0];
  if (!fichier) return;
  try {
    const lu = JSON.parse(await fichier.text());
    if (lu.format !== 'jdr-table') throw new Error('format');
    const blobs = [];
    for (const [id, data] of Object.entries(lu.images)) {
      if (!data.startsWith('data:image/')) throw new Error('image');
      blobs.push([id, await (await fetch(data)).blob()]);
    }
    if (!confirm('Remplacer la partie en cours par celle du fichier ?')) return;
    for (const [id, blob] of blobs) ajouterImage(blob, id);
    remplacerPartie({ ...etatVide(), ...lu.etat });
    dire('Partie chargée.');
  } catch {
    dire("Ce fichier n'est pas une partie exportée depuis La Table.");
  }
});

$('#btn-nouveau').addEventListener('click', () => {
  if (confirm('Effacer la carte, les dessins, les pions et les fiches ? Exporte la partie avant si tu veux la garder.')) {
    remplacerPartie(etatVide());
  }
});

/* ---------- Boutons et clavier ---------- */
$('#btn-premiere').addEventListener('click', () => importerTuile('0,0'));
$('#btn-remplacer').addEventListener('click', () => importerTuile(etat.courante));
$('#btn-retirer').addEventListener('click', retirerTuile);
$('#btn-ensemble').addEventListener('click', voirEnsemble);
$('#btn-zoom-plus').addEventListener('click', () => zoomer(1.3));
$('#btn-zoom-moins').addEventListener('click', () => zoomer(1 / 1.3));
$('#btn-pion').addEventListener('click', () => ouvrirAtelier());
$('#btn-annuler').addEventListener('click', () => $('#atelier').close());

addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]') || e.target.closest('input, textarea')) return;
  if (e.key === 'Escape') { activerCrayon(false); selectionner(null); ouvrirFiche(false); ouvrirDes(false); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); annulerTrait(); }
  const dir = { ArrowUp: 'haut', ArrowDown: 'bas', ArrowLeft: 'gauche', ArrowRight: 'droite' }[e.key];
  if (!dir || !etat.cellule) return;
  e.preventDefault();
  const [x, y] = coords(etat.courante);
  const k = cle(x + DIRS[dir].dx, y + DIRS[dir].dy);
  if (etat.tuiles[k]) allerA(k);
});

new ResizeObserver(() => {
  if (!etat.cellule) return;
  if (ensemble) { ensemble = false; voirEnsemble(); }
  else { camera.z = cadrer(etat.cellule.w, etat.cellule.h); placerCamera(); }
}).observe($('#vue'));

/* ---------- Démarrage ---------- */
(async () => {
  try {
    base = await ouvrirBase();
    const ids = await lire('images', 'getAllKeys');
    for (const id of ids) {
      const blob = await lire('images', 'get', id);
      images.set(id, { blob, url: URL.createObjectURL(blob) });
    }
    etat = migrer({ ...etatVide(), ...(await lire('partie', 'get', 'etat')) });
    sauver();
  } catch {
    dire('Ce navigateur bloque la sauvegarde. Exporte ta partie avant de fermer.');
  }
  dessinerReserve();
  dessinerIcones();
  dessinerFiches();
  allerA(etat.courante, false);
})();
