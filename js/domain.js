// Données et règles métier pures (sans écran) : listes Oasis, statuts, couleurs d'état, lecture CSV.
// Importées par app.js et testées par test/domain.test.mjs.
// sous-types : listes standard proposées, à corriger par Ahmed (Oasis en a d'autres)
// sous-types Oasis (relevés le 01/12/2026) ; pas de sous-type dans Oasis pour les autres types
export const INC_SUBTYPES = {
  Injury: ['Intracranial injuries', 'Fractures', 'Wounds, lacerations, amputations and internal organ damage', 'Burn', 'Injury to nerves and spinal cords', 'Traumatic joint/ligament and muscle/tendon injury', 'Other injuries'],
  Environmental: ['Release of pollutant / Spill', 'Wastewater release', 'Fauna / Flora interaction', 'Waste Management', 'Noise (airborne) / Vibration', 'Underwater noise', 'Air emissions', 'Energy / Natural resource consumption', 'Cultural Heritage', 'Site lighting'],
  Security: ['Armed Robbery', 'Burglary / Theft', 'Corruption attempt / Illegal activities / Fraud case', 'Cyber Crime', 'Intrusion / Unauthorized trespassing', 'Kidnap / Hostagetaking', 'Physical Attack', 'Socio political crisis /Strike /Demonstration /Riot', 'Terrorist attac /War /Curfew', 'Threat (Death, bomb)', 'Unexploded ordnance (UXO)'],
  Social: ['Moral harassment', 'Physical harassment / agression', 'Sexual harasement', 'Discrimination', 'Deviation from fair labor practices', 'Unwanted H&S effect on local communities'],
};

// ---------- Communication (C&T events) : toolbox, briefing, formation, campagne… ----------
// Communication = « C&T Event » d'Oasis : 4 types ; anciens types repris automatiquement
export const EVENT_TYPES = {
  training: { l: 'Formation', en: 'Training', c: '#1565C0' }, meeting: { l: 'Réunion', en: 'Meeting', c: '#0B7285' },
  comm: { l: 'Communication & participation', en: 'Communication & Participation', c: '#6A1B9A' }, award: { l: 'Récompense', en: 'Award/incentive', c: '#B7791F' },
};

export const EV_OLD = { toolbox: 'comm', briefing: 'comm', standdown: 'comm', campaign: 'comm', other: 'comm', kickoff: 'training' };

export const evNorm = e => { if (EV_OLD[e.type]) e.type = EV_OLD[e.type]; e.mode ||= 'register'; return e; };

export const EV_DUR = ['1/4 h', '1/2 h', '3/4 h', ...Array.from({ length: 40 }, (_, k) => `${k + 1} h`)];

export const EV_REC = ['BESIX/JV', 'Subcontractor', 'External', 'Upload List'];

export function parseCSV(t) {
  t = t.replace(/^\uFEFF/, ''); const sep = (t.split('\n')[0].match(/;/g) || []).length > (t.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
  const out = []; let row = [], f = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; }
    else if (ch === '"') q = true; else if (ch === sep) { row.push(f); f = ''; } else if (ch === '\n') { row.push(f.replace(/\r$/, '')); out.push(row); row = []; f = ''; } else f += ch;
  }
  if (f || row.length) { row.push(f); out.push(row); }
  return out;
}

// un seul langage : l'icône dit ce que c'est, la couleur ne dit que l'état
export const PST = { ok: '#2E7D32', watch: '#C98A00', bad: '#C62828', off: '#78909C', none: '#0B2D5B' };

export const pctState = pc => pc === null || pc === undefined ? PST.none : pc >= 0.8 ? PST.ok : pc >= 0.5 ? PST.watch : PST.bad;

// Produits dangereux = « Hazardous Product » d'Oasis
export const CH_STAGES = ['SDS to be reviewed', 'Under HSE Assessment', 'Validated', 'Rejected For Use'];

export const CH_CLASS = ['Not classified', 'Harmful', 'Flammable', 'Health hazard (CRM)', 'Hazardous for aquatic environment', 'Corrosive', 'Recipient under pressure', 'Toxic', 'Explosive', 'Oxidising agent', 'PBT', 'vPvB', 'PMT', 'Endocrine disruptor (ED)'];

export const chStage = x => x.stage || (x.approved === true ? 'Validated' : x.approved === false ? 'Rejected For Use' : 'SDS to be reviewed');

export const CH_ST_C = { Validated: '#2E7D32', 'Under HSE Assessment': '#C98A00', 'SDS to be reviewed': '#C98A00', 'Rejected For Use': '#C62828' };
// Types d'entreprise : clé interne → libellé affiché (à modifier ici si besoin)
export const COMPANY_TYPES = {
  entreprise: { label: 'Sous-traitant', plural: 'Sous-traitants', hint: 'réalise et livre un lot' },
  sub: { label: 'Prestataire', plural: 'Prestataires', hint: 'intervient puis repart (échafaudage, levage…)' },
};

export const PRIOS = ['High', 'Medium', 'Low'];

export const PRIO_FR = { High: 'Haute', Medium: 'Moyenne', Low: 'Basse' };

export const STATUSES = ['Open', 'In progress', 'To verify', 'Closed'];

export const STATUS_FR = { Open: 'Ouverte', 'In progress': 'En cours', 'To verify': 'À vérifier', Closed: 'Clôturée' };

export const MOD_IC = { observation: 'eye', inspection: 'clipboard', incident: 'alert', action: 'action', communication: 'megaphone', subs: 'users', permit: 'permit', rams: 'rams', lifts: 'crane', equipment: 'extinguisher', hazard: 'flask' };

export const LT_P = [['', 'Toutes les dates'], ['today', 'Aujourd’hui'], ['7', '7 derniers jours'], ['30', '30 derniers jours'], ['365', '12 derniers mois'], ['week', 'Cette semaine'], ['month', 'Ce mois-ci'], ['year', 'Cette année'], ['y', 'Par année…'], ['range', 'Du… au…']];

// ---------- observations HSE (séparées des audits) ----------
// Observation générale, ou sur un thème PRT (décrite, et si on veut notée critère par critère), ou audit complet.
// Les notes d'une observation ne comptent pas dans le score PRT des audits.
export const OBS_TYPES = {
  good: { l: 'Bonne pratique', c: '#2E7D32', ab: 'BP', icon: 'check' },
  act: { l: 'Acte dangereux', c: '#C62828', ab: 'AD', icon: 'user' },
  condition: { l: 'Condition dangereuse', c: '#D9480F', ab: 'CD', icon: 'alert' },
};

// ---------- incidents (modèle Oasis : Validate → Investigation → Closed, ou Cancelled) ----------
// Déclaration par n'importe qui, validation et clôture par un admin (Ahmed), enquête par le responsable désigné.
export const INC_TYPES = ['Injury', 'Illness', 'Environmental', 'Property Damage', 'Security', 'Commuting', 'Social', 'Near Miss', 'Fire'];

export const INC_TYPE_FR = { Injury: 'Blessure', Illness: 'Maladie', Environmental: 'Environnement', 'Property Damage': 'Dégâts matériels', Security: 'Sûreté', Commuting: 'Trajet', Social: 'Social', 'Near Miss': 'Presque accident', Fire: 'Incendie' };

export const INC_ACTIVITIES = ['Site (de)mobilization', 'Site Logistics', 'Surveying', 'Site Supervision', 'Demolition works', 'Deep foundations', 'Earthworks & dewatering', 'Concrete works', 'Mounting of prefabricated elements (concrete, steel)', 'Masonry', 'Facade & exterior cladding', 'Interior finishing', 'Landscaping', 'Roofing', 'MEP (interior & exterior)', 'Road works', 'Technical installation', 'Cable installation', 'Handing over to client', 'Special activities', 'Marine works', 'Commuting', 'Office work', 'Walking/Driving on site', 'Scaffolding', 'Housekeeping', 'General labouring', 'Temporary electrical installation', 'Non-work related activity', 'Plant Operation', 'Preventive/Corrective Maintenance', 'System monitoring', 'Shutdown/Startup Activities', 'Commissioning & Testing'];

export const SEVERITIES = ['Major', 'Serious', 'Moderate', 'Minor'];

export const SEV = { Major: { fr: 'Majeure', m: 'majeur', c: '#7A1010', fg: '#fff' }, Serious: { fr: 'Sérieuse', m: 'sérieux', c: '#C62828', fg: '#fff' }, Moderate: { fr: 'Modérée', m: 'modéré', c: '#F5B400', fg: '#1A1A1A' }, Minor: { fr: 'Mineure', m: 'mineur', c: '#A3B825', fg: '#1A1A1A' } };

export const INJ_CLASS = ['Fatality (FAT)', 'Lost Time Injury (LTI)', 'Restricted Work Case (RWC)', 'Medical Treatment Injury (MTI)', 'First Aid Injury (FAI)', 'No Treatment Injury (NTI)']; // ordre Oasis

export const INJ_EMPLOYER = ['JV-partner', 'Subcontractor', 'Client', 'Third party', 'Temporary worker'];

export const INJ_MECHANISM = ['Hitting object with part of body', 'Struck by moving object', 'Fall from height', 'Slip / trip / fall on same level', 'Caught in / between', 'Contact with electricity', 'Contact with hot / cold', 'Contact with chemical', 'Overexertion / manual handling', 'Vehicle / plant accident', 'Other'];

export const INJ_BODY = ['Head', 'Eyes', 'Face', 'Neck', 'Back', 'Trunk', 'Upper Limbs', 'Hands / fingers', 'Lower Limbs', 'Feet / toes', 'Multiple', 'Internal'];

// ---------- permis de travail (formulaires Smartsheet SAM2A + options standard à corriger par Ahmed) ----------
// Champs : t = text | area | date | time | num | yn | sel | multi ; req = obligatoire
export const PERMIT_TYPES = {
  hot: { l: 'Hot Works', fr: 'Travaux par point chaud', c: '#D9480F', icon: 'flame', f: [
    { k: 'hwType', l: 'Hot Works Type', t: 'multi', req: 1, o: ['Welding', 'Cutting (torch / grinder)', 'Grinding', 'Brazing / soldering', 'Open flame / torch-on roofing', 'Other'] },
    { k: 'hwOther', l: 'Other Hot Works', t: 'text' },
    { k: 'extType', l: 'Extinguisher Type', t: 'sel', req: 1, o: ['CO2', 'Dry powder (ABC)', 'Foam', 'Water mist'] },
    { k: 'extDue', l: 'Extinguisher inspection due date', t: 'date', req: 1 },
    { k: 'checks', l: 'Safety Checks', t: 'multi', req: 1, o: ['Combustibles removed within 10 m', 'Fire blankets / screens in place', 'Gas cylinders secured and checked', 'Fire detection isolated (approved)', 'Area ventilated', 'Hot work equipment inspected'] },
    { k: 'fireWatch', l: 'Fire Watch / hot work area monitoring', t: 'sel', req: 1, o: ['During works + 60 min after', 'During works + 30 min after', 'During works only'] },
    { k: 'comments', l: 'Additional Comments', t: 'area' }] },
  confined: { l: 'Confined Space', fr: 'Espace confiné', c: '#6A1B9A', icon: 'alert', f: [
    { k: 'operators', l: 'Names of Operators Entering', t: 'area' },
    { k: 'requirements', l: 'Confined space requirements', t: 'multi', req: 1, o: ['Atmosphere tested (O2, LEL, H2S, CO)', 'Continuous gas monitoring', 'Ventilation in place', 'Rescue plan and equipment', 'Standby attendant at entry', 'Communication means agreed', 'Entry log in place'] },
    { k: 'hazards', l: 'Potential Hazards', t: 'multi', req: 1, o: ['Oxygen deficiency', 'Toxic gases', 'Flammable atmosphere', 'Engulfment', 'Heat stress', 'Limited access / egress', 'Drowning'] },
    { k: 'controls', l: 'Common Controls', t: 'multi', req: 1, o: ['Forced ventilation', 'Personal gas detector', 'Harness and tripod', 'Breathing apparatus', 'Isolation of energies (LOTO)', '24 V lighting'] },
    { k: 'controlsInfo', l: 'Additional Information Common Controls', t: 'text' },
    { k: 'checks', l: 'Safety Checks completed', t: 'yn', req: 1 },
    { k: 'loto', l: 'Complete LOTO request form before proceeding', t: 'yn', req: 1 }] },
  hv: { l: 'Passage & Operations Under High Voltage', fr: 'Passage et travaux sous haute tension', c: '#F59F00', icon: 'alert', f: [
    { k: 'actions', l: 'Action Required', t: 'multi', req: 1, o: ['Goal posts / height gauges installed', 'Overhead line marked', 'Spotter / banksman present', 'Equipment height limited', 'Isolation requested from grid operator', 'Safe distance zone marked'] },
    { k: 'emergency', l: 'Have additional emergency procedures been implemented?', t: 'yn', req: 1 },
    { k: 'emergencyDesc', l: 'If yes, describe', t: 'text' },
    { k: 'chamber', l: 'Chamber number (drawing reference)', t: 'text' }] },
  lifting: { l: 'Lifting', fr: 'Levage', c: '#1565C0', icon: 'action', f: [
    { k: 'planNo', l: 'Approved Lifting Plan number', t: 'text', req: 1 },
    { k: 'planApproved', l: 'Has the lift plan been submitted and approved?', t: 'yn', req: 1 },
    { k: 'liftLocation', l: 'Location of Lift', t: 'text', req: 1 },
    { k: 'whatLifted', l: 'What is being lifted?', t: 'text', req: 1 },
    { k: 'supName', l: 'Lifting Supervisor — name', t: 'text', req: 1 },
    { k: 'supEmail', l: 'Lifting Supervisor — email', t: 'text', req: 1 },
    { k: 'walked', l: 'Has the lift been talked or walked through?', t: 'yn', req: 1 },
    { k: 'accessories', l: 'Additional lifting accessories considered', t: 'multi', req: 1, o: ['Slings', 'Shackles', 'Spreader beam', 'Lifting clamps', 'Vacuum lifter', 'Chains', 'None'] },
    { k: 'otherAcc', l: 'Other lifting accessories', t: 'text' },
    { k: 'weather', l: 'Weather forecast evaluated', t: 'yn', req: 1 },
    { k: 'competent', l: 'Competent slinger, rigger and banksman in place', t: 'yn', req: 1 },
    { k: 'exclusion', l: 'Exclusion zones agreed and barriers', t: 'yn', req: 1 },
    { k: 'groundTest', l: 'Ground pressure test completed', t: 'yn', req: 1 },
    { k: 'hraComm', l: 'Lift and HRAs communicated to involved workers', t: 'yn', req: 1 }] },
  ladder: { l: 'Ladder', fr: 'Échelle', c: '#2E7D32', icon: 'action', f: [
    { k: 'alt', l: 'Can this task be carried out from a safer alternative (MEWP, scaffold, podium)?', t: 'yn', req: 1 },
    { k: 'altReason', l: 'If no, state reason', t: 'text' },
    { k: 'height', l: 'Approximate Height (m)', t: 'num', req: 1 },
    { k: 'apply', l: 'Select all that apply', t: 'multi', req: 1, o: ['Step ladder', 'Leaning ladder', 'Platform ladder', 'Work under 30 min', 'Three points of contact possible', 'Tools carried in belt / bag'] },
    { k: 'harness', l: 'Is a safety harness required?', t: 'yn', req: 1 },
    { k: 'anchor', l: 'What is the anchor point?', t: 'text' },
    { k: 'measures', l: 'Control Measures', t: 'multi', req: 1, o: ['Ladder inspected and tagged', 'Secured at top or footed', 'Stable and level ground', 'Area below barriered', 'Second person present'] },
    { k: 'otherMeasures', l: 'Other Control Measures', t: 'text' }] },
  dig: { l: 'Dig or Break Ground', fr: 'Fouille / percement du sol', c: '#795548', icon: 'action', maxDays: 7, f: [
    { k: 'blackHats', l: 'Name of the Black Hats in charge', t: 'text', req: 1 },
    { k: 'known', l: 'Known services identified in the area?', t: 'yn', req: 1 },
    { k: 'scanned', l: 'Buried services identified via scanning?', t: 'yn', req: 1 },
    { k: 'isolated', l: 'Existing services isolated if required?', t: 'yn', req: 1 },
    { k: 'measures', l: 'Implemented protective measures', t: 'multi', req: 1, o: ['Services marked on the ground', 'Hand digging near services', 'Trench support / shoring', 'Edge protection / barriers', 'Safe access ladder', 'Spoil kept 1 m from edge', 'Daily inspection'] }] },
  roof: { l: 'Roof Access', fr: 'Accès toiture', c: '#37474F', icon: 'action', f: [
    { k: 'personnel', l: 'All personnel requiring roof access', t: 'area' },
    { k: 'purpose', l: 'Work description and purpose', t: 'area', req: 1 },
    { k: 'roofLoc', l: 'Roof location', t: 'text', req: 1 },
    { k: 'exact', l: 'Exact location on roof', t: 'text' },
    { k: 'evac', l: 'Emergency evacuation procedures in place', t: 'yn', req: 1 },
    { k: 'addPermit', l: 'Additional permit to work required?', t: 'yn', req: 1 },
    { k: 'addPermits', l: 'State additional permits', t: 'text' },
    { k: 'loto', l: 'LOTO required or already in place?', t: 'yn', req: 1 },
    { k: 'lotoDetails', l: 'If yes, details', t: 'text' }] },
  ope: { l: 'OPE', fr: 'OPE', c: '#0B7285', icon: 'action', f: [
    { k: 'reason', l: 'Reason for Permit', t: 'sel', req: 1, o: ['Work at an unprotected edge', 'Opening in floor / roof', 'Removal of edge protection', 'Work near an opening', 'Other'] },
    { k: 'otherReason', l: 'Other Reason', t: 'text' },
    { k: 'tieOff', l: 'Tie-Off Point Location where applicable', t: 'text' },
    { k: 'servicesIso', l: 'Does work require services to be isolated?', t: 'yn', req: 1 },
    { k: 'servicesWhere', l: 'If yes, where / what', t: 'text' },
    { k: 'requirements', l: 'Requirements', t: 'multi', req: 1, o: ['Harness with double lanyard', 'Certified anchor point', 'Rescue plan', 'Barriers and signage', 'Covers marked "HOLE"', 'Supervisor present'] },
    { k: 'measures', l: 'Implemented protective measures', t: 'multi', req: 1, o: ['Edge protection reinstated after work', 'Area below barriered', 'Toe boards', 'Safety net'] }] },
  special: { l: 'Special Conditions', fr: 'Conditions particulières', c: '#AD1457', icon: 'alert', f: [
    { k: 'conditions', l: 'Special conditions of the work', t: 'area', req: 1 },
    { k: 'risks', l: 'Specific risks', t: 'area', req: 1 },
    { k: 'measures', l: 'Additional control measures', t: 'area', req: 1 }] },
  access: { l: 'Site Access & Delivery', fr: 'Accès chantier et livraison', c: '#5C7CFA', icon: 'action', f: [
    { k: 'supplier', l: 'Supplier / transport company', t: 'text', req: 1 },
    { k: 'vehicle', l: 'Vehicle type', t: 'sel', req: 1, o: ['Truck', 'Semi-trailer', 'Mobile crane', 'Concrete mixer', 'Van', 'Exceptional transport'] },
    { k: 'plate', l: 'Number plate', t: 'text' },
    { k: 'gate', l: 'Access gate', t: 'text', req: 1 },
    { k: 'unloading', l: 'Unloading means', t: 'multi', o: ['Forklift', 'Telehandler', 'Crane', 'Manual'] },
    { k: 'route', l: 'Route on site / unloading area', t: 'text' },
    { k: 'banksman', l: 'Banksman / guide provided', t: 'yn', req: 1 }] },
};

// chaîne d'approbation (décision d'Axel) : 4 étapes pour tous les types
export const PERMIT_STEPS = [{ job: 'cm', l: 'Construction Manager' }, { job: 'hsem', l: 'HSE Manager' }, { job: 'client_cm', l: 'Construction Manager client' }, { job: 'client_hse', l: 'HSE Manager client' }];
/** v4.91 : une RAMS est approuvée par le client ; un lifting plan par le lift director du projet puis par le client */
export const CLIENT_JOBS = ['client_hse', 'client_cm'];
export const RAMS_STEPS = [{ jobs: CLIENT_JOBS, l: 'Client', s: 'Client' }];
export const LIFT_STEPS = [{ lift: true, l: 'Lift director', s: 'Lift director' }, { jobs: CLIENT_JOBS, l: 'Client', s: 'Client' }];

// ---------- Équipement QHSE (modèle Oasis : types et sous-types, exigences d'inspection / d'étalonnage, statuts) ----------
export const EQ_CATS = {
  emergency: { l: 'Emergency response', fr: 'Urgence et secours', sub: ['Fire extinguisher', 'First aid material', 'Spill kit', 'AED', 'Eyewash station', 'Fire blanket', 'Fire hose reel', 'Stretcher and related lifting accessories', 'Spine board', 'Lifebuoy', 'Life Raft', 'Medical equipment', 'Oxygen cylinders', 'Rescue winch', 'Siren', 'Wheel chair'] },
  monitoring: { l: 'Monitoring & measuring', fr: 'Mesure et surveillance', sub: ['Collective gas monitoring device', 'Noise/sound level meter', 'Luxmeter', 'Anemometer', 'Temperature meter', 'Wet Bulb Globe Temperature meter', 'Water quality tester', 'Alcohol meter', 'In Vehicle Monitoring System'] },
  ppe: { l: 'PPE', fr: 'EPI', sub: ['Fall arrest harness', 'Respiratory system', 'Portable gas monitoring device', 'Personal floatation device'] },
  plant: { l: 'Plant & equipment', fr: 'Engins et matériel', sub: ['Excavator', 'Wheel loader', 'Dumper', 'Telehandler', 'Forklift', 'Mobile elevating work platform', 'Roller', 'Road vehicle', 'Generator', 'Compressor', 'Welding machine', 'Concrete mixer', 'Power tool', 'Cordless tool', 'Angle grinder', 'Cut-off saw', 'Hand tool'] },
  lifting: { l: 'Lifting equipment', fr: 'Appareils de levage', sub: ['Tower crane', 'Mobile crane', 'Crawler crane', 'Loader crane (truck)', 'Hoist', 'Winch', 'Construction hoist', 'Vacuum lifter'] },
  accessory: { l: 'Lifting accessories', fr: 'Accessoires de levage', sub: ['Chain sling', 'Wire rope sling', 'Webbing sling', 'Round sling', 'Shackle', 'Hook', 'Spreader beam', 'Lifting clamp', 'Eyebolt'] },
  height: { l: 'Work at height', fr: 'Travail en hauteur', sub: ['Scaffold', 'Mobile scaffold tower', 'Ladder', 'Step ladder', 'Podium', 'Rope access kit'] },
  security: { l: 'Security', fr: 'Sûreté', sub: [] },
  other: { l: 'Other', fr: 'Autre', sub: [] },
};

export const EQ_ST = { recheck: { fr: 'À revérifier', c: '#B45309', fg: '#fff' }, gates: { fr: 'Mise en service en cours', c: '#5C6B7A', fg: '#fff' }, repair: { fr: 'En réparation', c: '#8D5A00', fg: '#fff' }, scrap: { fr: 'Rebut', c: '#424242', fg: '#fff' }, registered: { fr: 'Utilisable', c: '#2E7D32', fg: '#fff' }, due: { fr: 'Contrôle à faire bientôt', c: '#F5B400', fg: '#1A1A1A' }, overdue: { fr: 'Contrôle en retard', c: '#C62828', fg: '#fff' }, out: { fr: 'Hors service', c: '#7A1010', fg: '#fff' } };

export const EQ_OWN = { jv: 'BESIX/JV', rented: 'Loué', sub: 'Sous-traitant' };

// secteurs du plan : une couleur douce chacun, dans un ordre fixe
export const SECTORS = ['Nord', 'Ouest', 'Bâtiment', 'Est', 'Sud'];

export const OBS_ST = { good: PST.ok, condition: PST.watch, act: PST.bad };

export const INC_STAGE_FR = { validate: 'À valider', investigation: 'Enquête', closed: 'Clôturé' };

export const PERM_ST_FR = { pending: 'À approuver', approved: 'Approuvé', refused: 'Refusé', closed: 'Clôturé' };

export const EQ_PST = { registered: PST.ok, due: PST.watch, overdue: PST.bad, out: PST.off, gates: PST.watch, repair: PST.off, scrap: PST.off, recheck: PST.watch };

export const EQ_IC = { 'Fire extinguisher': 'extinguisher', 'First aid material': 'plus', AED: 'plus', 'Fire hose reel': 'extinguisher', 'Fire blanket': 'extinguisher', Lifebuoy: 'lifebuoy' };

export const EQ_FR = { 'Fire extinguisher': 'Extincteurs', 'First aid material': 'Trousses de secours', AED: 'Défibrillateurs', 'Eyewash station': 'Rince-œil', 'Spill kit': 'Kits anti-pollution', 'Fire blanket': 'Couvertures anti-feu', 'Fire hose reel': 'RIA', 'Stretcher and related lifting accessories': 'Brancards', 'Collective gas monitoring device': 'Détecteurs de gaz', 'Fall arrest harness': 'Harnais',
  Excavator: 'Pelle hydraulique', 'Wheel loader': 'Chargeuse', Dumper: 'Dumper', Telehandler: 'Chariot télescopique', Forklift: 'Chariot élévateur', 'Mobile elevating work platform': 'Nacelle élévatrice', Roller: 'Rouleau compresseur', 'Road vehicle': 'Véhicule', Generator: 'Groupe électrogène', Compressor: 'Compresseur', 'Welding machine': 'Poste à souder', 'Concrete mixer': 'Bétonnière', 'Power tool': 'Outillage électroportatif', 'Cordless tool': 'Visseuse / outil sur batterie', 'Angle grinder': 'Meuleuse', 'Cut-off saw': 'Découpeuse', 'Hand tool': 'Outillage à main',
  'Tower crane': 'Grue à tour', 'Mobile crane': 'Grue mobile', 'Crawler crane': 'Grue sur chenilles', 'Loader crane (truck)': 'Grue de camion', Hoist: 'Palan', Winch: 'Treuil', 'Construction hoist': 'Monte-charge de chantier', 'Vacuum lifter': 'Ventouse de levage',
  'Chain sling': 'Élingue chaîne', 'Wire rope sling': 'Élingue câble', 'Webbing sling': 'Élingue sangle', 'Round sling': 'Élingue ronde', Shackle: 'Manille', Hook: 'Crochet', 'Spreader beam': 'Palonnier', 'Lifting clamp': 'Pince de levage', Eyebolt: 'Anneau de levage',
  Scaffold: 'Échafaudage', 'Mobile scaffold tower': 'Échafaudage roulant', Ladder: 'Échelle', 'Step ladder': 'Escabeau', Podium: 'Podium', 'Rope access kit': 'Kit d’accès sur cordes' };
