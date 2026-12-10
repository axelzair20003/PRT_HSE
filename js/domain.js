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
  improve: { l: 'Piste d’amélioration', c: '#1565C0', ab: 'PA', icon: 'bulb' }, // v5.60 : « Opportunity for improvement » d'Oasis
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
// Champs : t = text | area | date | time | num | yn | sel | multi ; req = obligatoire ; na = Oui/Non/N.A. ; if = [clé, valeur] affiché seulement si la réponse correspond (v5.36 : questions exactes des formulaires Smartsheet SAM2A)
export const PERMIT_TYPES = {
  hot: { l: 'Hot Works', fr: 'Travaux par point chaud', c: '#D9480F', icon: 'flame', maxDays: 1, f: [
    { k: 'hwType', l: 'Hot Works Type (select all that apply)', t: 'multi', req: 1, o: ['Welding', 'Brazing', 'Soldering', 'Grinding', 'Open flames', 'Blow torch', 'Use of bitumen and/or tar boilers', 'Hot air blower', 'Cutting', 'Other (please specify)'] },
    { k: 'hwOther', l: 'Other Hot Works', t: 'text', req: 1, if: ['hwType', 'Other (please specify)'] },
    { k: 'equip', l: 'Hot work equipment checks', t: 'multi', req: 1, if: ['hwType', ['Welding', 'Blow torch', 'Cutting']], o: ['Gas cylinders secured upright and in good condition', 'Flashback arrestors fitted', 'Hoses, regulators and torch inspected'] },
    { k: 'detection', l: 'Fire detection to be isolated / covered during the works?', t: 'yn', na: 1, req: 1, noOk: 1 },
    { k: 'detectionBy', l: 'Isolated by (name / company) — to be reinstated at the end of the works', t: 'text', req: 1, if: ['detection', true] },
    { k: 'extType', l: 'Extinguisher Type', t: 'multi', req: 1, o: ['Water (Class A)', 'AFFF Foam (Class A and B)', 'Carbon dioxide (Class B)', 'Dry powder (Class A, B and C)', 'Fire Blanket'] },
    { k: 'extDue', l: 'Extinguisher inspection due date', t: 'date', req: 1 },
    { k: 'checks', l: 'Safety Checks (select all that apply)', t: 'multi', req: 1, o: ['Area clean of combustible materials (10 m / 32 ft)', 'All fixed flammable / combustible material within 10 m (32 ft) protected with non-combusting covers', 'Continuous fire watch for the duration of work and minimum 1 hour following completion of works', 'If required, the area above / below has been assessed', 'Barriers and signage in place', 'Screen protection in place', 'Task specific PPE worn', 'Heat conduction (from one room or floor to another) considered', 'Explosive atmosphere considerations', 'HW taking place near fixed electrical equipment'] },
    { k: 'fireWatchName', l: 'Fire watch — name', t: 'text', req: 1 },
    { k: 'fireWatch', l: 'Fire Watch / hot work area monitoring', t: 'multi', req: 1, o: ['Fire watch will be provided during and for 1 hour after work, including any coffee or lunch breaks', 'Fire watch is trained in use of this equipment and familiar with location of sounding alarm'] },
    { k: 'comments', l: 'Additional Comments', t: 'area' }] },
  confined: { l: 'Confined Space', fr: 'Espace confiné', c: '#6A1B9A', icon: 'alert', f: [
    { k: 'avoid', l: 'Can the work in the confined space be avoided?', t: 'yn', req: 1, noOk: 1, badYes: 1 },
    { k: 'operators', l: 'Names of Operators Entering Confined Space', t: 'area' },
    { k: 'requirements', l: 'Confined space requirements', t: 'multi', req: 1, o: ['Is additional lighting required', 'Is Specific Hazard identified', 'Rescue Plan Submitted & Approved (Copy Available at the Workplace)', 'Certificates of competence', 'Inflows Stopped, Equipment Isolated & Locked Off', 'Cleaning / Purging / Inerting complete', 'Forced Air Ventilation in Place', 'Tripod in Place', 'Harness in Place', 'Personal Gas Monitor in Place'] },
    { k: 'hazards', l: 'Potential Hazards (select all that apply)', t: 'multi', req: 1, o: ['Entrapment / Engulfment', 'Explosive / Combustible Atmosphere', 'Oxygen Deficiency / Enrichment', 'Toxic Gas / Vapours / Fumes', 'Heat Stress', 'Restricted Access / Egress'] },
    { k: 'controls', l: 'Common Controls (select all that apply)', t: 'multi', req: 1, o: ['Additional permits required i.e. Hot Works', 'Atmospheric / Continuous Monitoring', 'Emergency Escape Set - Respiratory', 'Fall Protection', 'Lighting Adequate - Intrinsically Safe', 'LOTO (Electrical / Mechanical) in Place', 'Mechanical Rescue', 'Phone Checked / Radio', 'Pre-Entry Briefing / Introduction', 'Protective Clothing - Suitable for Activity', 'Rescue Equipment', 'Resuscitation Equipment', 'Tally System', 'Time Limitation', 'Topman', 'Warning Signs / Barriers in Place', 'Warning Systems for Rainfall / Tides in Place'] },
    { k: 'controlsInfo', l: 'Additional Information Common Controls', t: 'text' },
    { k: 'checks', l: 'Safety Checks', t: 'multi', req: 1, o: ['RAMS has been clearly communicated to all workers involved', 'All works to be executed in accordance with the relevant RAMS', 'LMRA/SPA in place and communicated to all workers involved', 'Air quality tested by a competent person', 'Air monitoring device holds a valid certification', 'Work area inspected prior to work', 'Task to be coordinated with others if applicable', 'Exclusion zone in place', 'All live energy sources in the vicinity of the work are secured / isolated - if applicable', 'Additional task relevant PPE is worn if required', 'Operatives equipped with an air monitoring detecting device', 'Adequate tools enabling continuous communication in place', 'Adequate signage in place', 'Additional task lighting in place', 'Designated and certified watchman at the hole, present at all times', 'Certification of people and materials provided and available on demand', 'Operatives aware of what should be done in case of rescue', 'All equipment checked and intrinsically safe', 'Additional means of ventilation provided if required'] },
    { k: 'loto', l: 'Complete LOTO request form before proceeding', t: 'yn', na: 1, req: 1, noOk: 1 },
    { k: 'lotoRef', l: 'LOTO request number', t: 'text', req: 1, if: ['loto', true] },
    { k: 'hotRef', l: 'Hot Works permit number (PTW-…)', t: 'text', req: 1, if: ['controls', 'Additional permits required i.e. Hot Works'] }] },
  hv: { l: 'Passage & Operations Under High Voltage', fr: 'Passage et travaux sous haute tension', c: '#F59F00', icon: 'alert', maxWorkDays: 5, noRams: 1, f: [
    { k: 'locations', l: 'Exact Location(s)', t: 'multi', req: 1, o: ['Campus Entrance', 'SAM2A Exit', 'Campus P1', 'SAM3A Constructionsite west', 'SAM3A Storage Area'] },
    { k: 'sitePlan', l: 'Site plan created', t: 'yn', req: 1 },
    { k: 'sitePlanLink', l: 'Link to site plan', t: 'text', if: ['sitePlan', true] },
    { k: 'workType', l: 'Type of Work / Activity', t: 'sel', req: 1, o: ['Cranes, MEWP, Concrete Pumps, Pile Drivers', 'Special Transport, Oversized Loads, Construction Vehicles', 'Construction Machinery', 'Soil Transport / Roofing / Steel erection'] },
    { k: 'oversize', l: 'Permit OVERSIZED LOAD / SPECIAL TRANSPORT needed?', t: 'yn', noOk: 1 },
    { k: 'oversizeRef', l: 'Oversized load / special transport permit reference', t: 'text', req: 1, if: ['oversize', true] },
    { k: 'machine', l: 'Equipment / Machine Type', t: 'text' },
    { k: 'plate', l: 'Licence Plate / Plant ID', t: 'text', req: 1 },
    { k: 'height', l: 'Max. Transport / Work Height (m)', t: 'num', req: 1 },
    { k: 'voltage', l: 'Identified Voltage Level', t: 'sel', req: 1, o: ['150 kV', 'Unknown'] },
    { k: 'limiters', l: 'Machines are equipped with mechanical / electronic height or slew limiters (tested and activated)', t: 'yn', na: 1, req: 1 },
    { k: 'gauges', l: 'Height gauges / goal posts in place and safe clearance to the line confirmed', t: 'yn', req: 1 },
    { k: 'spotter', l: 'Dedicated Spotter / Safety Watch appointed on the ground', t: 'yn', req: 1 },
    { k: 'spotterName', l: 'Spotter’s name', t: 'text', req: 1, if: ['spotter', true] }] },
  lifting: { l: 'Lifting', fr: 'Levage', c: '#1565C0', icon: 'action', f: [
    { k: 'planNo', l: 'Approved Lifting Plan number', t: 'text', req: 1 },
    { k: 'planApproved', l: 'Has the lift plan been submitted and approved for this lift?', t: 'yn', req: 1 },
    { k: 'liftLocation', l: 'Location of Lift', t: 'text', req: 1 },
    { k: 'whatLifted', l: 'What is being lifted?', t: 'text', req: 1 },
    { k: 'supName', l: 'Name of Lifting Supervisor supervising the lift', t: 'text', req: 1 },
    { k: 'supEmail', l: 'Lifting Supervisor Email Address', t: 'text', req: 1 },
    { k: 'walked', l: 'Has the lift been talked or walked through?', t: 'yn', req: 1 },
    { k: 'accessories', l: 'Additional lifting accessories considered', t: 'multi', req: 1, o: ['Spreader Beam', 'Blockchains', 'Shields', 'Additional Mats', 'Other'] },
    { k: 'otherAcc', l: 'Other lifting accessories', t: 'text', if: ['accessories', 'Other'], req: 1 },
    { k: 'weather', l: 'Has the weather forecast been evaluated?', t: 'yn', req: 1 },
    { k: 'windFc', l: 'Forecast wind speed during the lift, gusts included (km/h)', t: 'num', req: 1 },
    { k: 'competent', l: 'Competent slinger, rigger and banksman in place', t: 'yn', req: 1 },
    { k: 'exclusion', l: 'Exclusion zones have been agreed and barriers are in place', t: 'yn', req: 1 },
    { k: 'groundTest', l: 'Ground pressure test completed', t: 'yn', req: 1 },
    { k: 'hraComm', l: 'Lift and HRAs communicated to involved workers', t: 'yn', req: 1 }] },
  ladder: { l: 'Ladder', fr: 'Échelle', c: '#2E7D32', icon: 'action', f: [
    { k: 'alt', l: 'Can this task be carried out from a safer means of access?', t: 'yn', req: 1, noOk: 1, badYes: 1 },
    { k: 'altWhich', l: 'Which one?', t: 'multi', req: 1, if: ['alt', true], o: ['Scaffold', 'MEWP', 'Mobile Scaffold', 'Proprietary access system'] },
    { k: 'altReason', l: 'State the reason why a ladder is needed', t: 'area', req: 1, if: ['alt', false] },
    { k: 'height', l: 'Approximate Height (m)', t: 'num', req: 1 },
    { k: 'ladderEq', l: 'Ladder used (from the equipment register)', t: 'eqsel', eq: 'ladder', req: 1 },
    { k: 'ladderNo', l: 'Ladder number (not in the register)', t: 'text', req: 1, if: ['ladderEq', 'Not in the register'] },
    { k: 'apply', l: 'Select all that apply', t: 'multi', req: 1, all: 1, o: ['Three points of contact are available for the user', 'The work is of light-duty', 'The duration of work is less than 20 mins'] },
    { k: 'harness', l: 'Is a safety harness required?', t: 'yn', req: 1, noOk: 1 },
    { k: 'anchor', l: 'What is the anchor point?', t: 'text', req: 1, if: ['harness', true] },
    { k: 'measures', l: 'Control Measures to be Implemented', t: 'multi', req: 1, o: ['Ladder to be tied or footed at all times, tie off where possible, short duration on ladder', 'Area below cordoned off (falling objects, ladder being struck)', 'Use of straight ladder included in the task LMRA', 'Tool tethers used', 'Ladder tag in date and ladder in good working order', 'Ladder inspected before each use', 'Protection of installed material in place', 'Height to base ratio of 4:1', 'Height of the ladder adequate (no standing on the top rung, no overreaching)', 'Suitable anchor point identified for lanyard', 'Floor condition is good', 'Non-conductive ladder used near live electrical equipment', 'Ladder kept away from doorways, passageways or the edge of an open door', 'Spotter in place', 'Operatives aware of best practices and of the risk assessment for the ladder', 'Reminder: no large or heavy object carried while climbing', 'LMRA/SPA in place and communicated to all parties involved', 'Exclusion zone in place', 'Signage in place', 'Ladders secured and stored away at the end of the task'] }] },
  dig: { l: 'Dig or Break Ground', fr: 'Fouille / percement du sol', c: '#795548', icon: 'action', maxDays: 7, f: [
    { k: 'blackHats', l: 'Name of the Black Hats in charge', t: 'text', req: 1 },
    { k: 'known', l: 'Are there known services identified in the area?', t: 'yn', req: 1, noOk: 1 },
    { k: 'scanned', l: 'Have buried services been identified via scanning?', t: 'yn', req: 1 },
    { k: 'isolated', l: 'Have existing services been isolated (if required)?', t: 'yn', na: 1, req: 1, noOk: 1 },
    { k: 'measures', l: 'Implemented protective measures', t: 'multi', req: 1, o: ['A temporary works design is in place and equipment for support is available on site', 'All service drawings and background information are available, marked up and reviewed to locate known services', 'Type of Fencing / Protection', 'Area checked for manholes / inspection chambers, stop valve chambers or other signs (street lighting…)', 'Training certificates provided (operator(s) and banksman)', 'CAT scan / Genny of the area done and all known services marked on the ground; calibrated CAT / Genny and trained user available during the works', 'No overhead cables or height restrictions in place', 'Electronic / paper copy of this approved permit kept by all operators', 'If mechanical excavation is used, service type and excavation method assessed and suitable', 'Exclusion zone around the work area in place', 'Restriction zones (minimum 2 m back from excavation edge)', 'Adequate signage in place', 'Traffic Management in place', 'Edge protection in place', 'All works executed in accordance with the relevant RAMS', 'RAMS clearly communicated to all workers involved', 'LMRA/SPA in place and shared with all the workers involved', 'Safe hand digging to uncover services within 500 mm either side of expected / located services', 'Adequate tools for communication in place'] },
    { k: 'fencing', l: 'Type of fencing / protection', t: 'text', req: 1, if: ['measures', 'Type of Fencing / Protection'] },
    { k: 'operators', l: 'Name of operator(s) and banksman', t: 'text', req: 1, if: ['measures', 'Training certificates provided (operator(s) and banksman)'] }] },
  roof: { l: 'Roof Access', fr: 'Accès toiture', c: '#37474F', icon: 'action', f: [
    { k: 'personnel', l: 'All personnel that will require roof access', t: 'area' },
    { k: 'purpose', l: 'Work description and purpose for roof access', t: 'area', req: 1 },
    { k: 'roofLoc', l: 'Roof location', t: 'sel', req: 1, projList: 'roofs', o: ['FSA', 'DCH', 'MYD', 'WWTP', 'Sprinkler Pump House'] },
    { k: 'exact', l: 'Exact location of works on roof', t: 'text' },
    { k: 'evac', l: 'Emergency evacuation procedures', t: 'yn', na: 1, req: 1 },
    { k: 'addPermit', l: 'Additional permit to work required?', t: 'yn', na: 1, req: 1, noOk: 1 },
    { k: 'addPermits', l: 'Please state additional required permits', t: 'text', req: 1, if: ['addPermit', true] },
    { k: 'loto', l: 'LOTO required or already in place?', t: 'yn', na: 1, req: 1, noOk: 1 },
    { k: 'lotoDetails', l: 'If yes – details', t: 'text', req: 1, if: ['loto', true] }] },
  ope: { l: 'OPE', fr: 'OPE – Ouverture de chambres et regards', c: '#0B7285', icon: 'action', f: [
    { k: 'chamber', l: 'Chamber number (drawing reference)', t: 'text' },
    { k: 'actions', l: 'Action Required (check all that apply)', t: 'multi', req: 1, o: ['LMRA/SPA in place and communicated to all workers involved', 'Work area inspected prior to work', 'Exclusion zone around the area in place', 'Spotter in place', 'Additional task relevant PPE worn if required (safety harness with shock absorber lanyards)', 'Cover anchored down if required', 'RAMS has been clearly communicated to all workers involved', 'All works to be executed in accordance with the relevant RAMS', 'Adequate tools enabling communication in place', 'Covers need to be installed upon leaving work area at all times', 'Adequate signage in place', 'Additional task lighting in place'] },
    { k: 'emergency', l: 'Have additional emergency procedures been implemented?', t: 'yn', na: 1, req: 1, noOk: 1 },
    { k: 'emergencyDesc', l: 'If yes, describe', t: 'text', req: 1, if: ['emergency', true] }] },
  special: { l: 'Special Conditions', fr: 'Conditions particulières', c: '#AD1457', icon: 'alert', f: [
    { k: 'reason', l: 'Reason for Permit', t: 'multi', req: 1, o: ['Access out of a MEWP', 'Use of hop up', 'Work front inaccessible with standard (limited space / constricted access or egress point)', 'Restricted access area (limited space / constricted access or egress point)', 'Specific work at height activity requires this task'] },
    { k: 'otherReason', l: 'Other Reason for Permit', t: 'text' },
    { k: 'tieOff', l: 'Tie-Off Point Location where applicable', t: 'text' },
    { k: 'servicesIso', l: 'Does work require any services to be isolated?', t: 'yn', na: 1, req: 1, noOk: 1 },
    { k: 'servicesWhere', l: 'If yes, where and what to be isolated', t: 'text', req: 1, if: ['servicesIso', true] },
    { k: 'requirements', l: 'Requirements (select all that apply)', t: 'multi', req: 1, o: ['MEWP Hop Up Procedure to be followed', 'MEWP basket is clear of material', 'Appropriate anchor point has been identified', '100% Tie-Off (with Tie-Off Point Identified)', 'Rescue Plan Agreed (for MEWP hop up or restricted access)', 'Task to be Walked HSE', 'Full-Time Spotter Required', 'Precautions to be Identified on LMRA', 'Other'] },
    { k: 'otherReq', l: 'Other requirements', t: 'text', req: 1, if: ['requirements', 'Other'] },
    { k: 'measures', l: 'Implemented protective measures', t: 'multi', req: 1, o: ['All works to be executed in accordance with relevant RAMS', 'RAMS has been clearly communicated to all workers involved', 'LMRA/SPA in place and communicated to all workers involved', 'Exclusion zone set up', 'Traffic Management in place', 'Spotter in place', '100% Tie-Off', 'Appropriate anchor point has been identified', 'MEWP Hop Up Procedure to be followed', 'Adequate task emergency procedure in place', 'Adequate task PPE provided', 'Adequate task lighting in place if required', 'Tool tethers in use'] }] },
  coshh: { l: 'COSHH Storage Request', fr: 'Demande de stockage COSHH (produits dangereux)', c: '#E65100', icon: 'flask', noRams: 1, f: [
    { k: 'storeName', l: 'Storage area name (shown in the hazardous products inventory)', t: 'text', req: 1 },
    { k: 'products', l: 'Products to be stored (COSHH name, manufacturer, quantity)', t: 'area', req: 1 },
    { k: 'use', l: 'Describe intended use of the chemicals', t: 'area', req: 1 },
    { k: 'pack', l: 'Does the request involve packages, recipients or fuel (bowsers / tanks)?', t: 'multi', req: 1, o: ['Packages', 'Recipients', 'Fuel (bowsers / tanks)'] },
    { k: 's1', l: 'Clearly identified storage area', t: 'yn', na: 1, req: 1 },
    { k: 's2', l: 'Signage with company information', t: 'yn', na: 1, req: 1 },
    { k: 's3', l: 'Easily accessible', t: 'yn', na: 1, req: 1 },
    { k: 's4', l: 'Checked weekly', t: 'yn', na: 1, req: 1 },
    { k: 's5', l: 'Impervious storage area (geomembrane, concrete or other)', t: 'yn', na: 1, req: 1 },
    { k: 'd6', l: 'Inventory of all hazardous chemicals available', t: 'yn', na: 1, req: 1 },
    { k: 'd7', l: 'Inventory list not older than 6 months', t: 'yn', na: 1, req: 1 },
    { k: 'd8', l: 'Safety Data Sheet (SDS) available for each product', t: 'yn', na: 1, req: 1 },
    { k: 'd9', l: 'SDS within 5 years of the last issue date', t: 'yn', na: 1, req: 1 },
    { k: 'd10', l: 'Recipients, bowsers and tanks clearly identified with their content', t: 'yn', na: 1, req: 1 },
    { k: 'f11', l: 'Flammable materials (GHS02) stored accordingly', t: 'yn', na: 1, req: 1 },
    { k: 'f12', l: 'Flammable materials (GHS02) protected from heat and ignition sources', t: 'yn', na: 1, req: 1 },
    { k: 'f13', l: 'Chemicals that can react together are stored separately', t: 'yn', na: 1, req: 1 },
    { k: 'f14', l: 'If stored together, a minimum distance of 3 m is kept', t: 'yn', na: 1, req: 1 },
    { k: 'e15', l: 'Sufficient fire extinguishers of the appropriate type', t: 'yn', na: 1, req: 1 },
    { k: 'e16', l: 'Neutralising agents / rinsing material in the vicinity', t: 'yn', na: 1, req: 1 },
    { k: 'e17', l: 'Spill response procedure displayed (with point of contact)', t: 'yn', na: 1, req: 1 },
    { k: 'e18', l: 'Weekly inspection performed to check for signs of leaks', t: 'yn', na: 1, req: 1 },
    { k: 'e19', l: 'Spill kit with absorbent materials in the vicinity', t: 'yn', na: 1, req: 1 },
    { k: 'r20', l: 'Hazardous chemicals stored on retention tanks / drip trays', t: 'yn', na: 1, req: 1 },
    { k: 'r21', l: 'Retention can hold 110 % of the volume of the largest container', t: 'yn', na: 1, req: 1 },
    { k: 'r22', l: 'All recipients and materials properly closed off and secured', t: 'yn', na: 1, req: 1 },
    { k: 'r23', l: 'All recipients and materials are closed', t: 'yn', na: 1, req: 1 },
    { k: 't24', l: 'Bowsers / tanks are double bunded (or with a secondary bund)', t: 'yn', na: 1, req: 1, if: ['pack', 'Fuel (bowsers / tanks)'] },
    { k: 't25', l: 'Bowsers / tanks within their inspection date (certificate valid)', t: 'yn', na: 1, req: 1, if: ['pack', 'Fuel (bowsers / tanks)'] },
    { k: 't26', l: 'Drip tray or absorbent material stored underneath', t: 'yn', na: 1, req: 1, if: ['pack', 'Fuel (bowsers / tanks)'] },
    { k: 't27', l: 'Pumps, nozzles… stored in a dry and bunded area', t: 'yn', na: 1, req: 1, if: ['pack', 'Fuel (bowsers / tanks)'] },
    { k: 'h28', l: 'Small packages preferred to limit pouring and handling', t: 'yn', na: 1, req: 1 },
    { k: 'h29', l: 'Specific training on handling of hazardous products given', t: 'yn', na: 1, req: 1 },
    { k: 'h30', l: 'Emergency procedure in case of exposure / contact with the product', t: 'yn', na: 1, req: 1 },
    ] },
  access: { l: 'Site Access & Delivery – Oversized Load / Special Transport', fr: 'Accès chantier et livraison – transport exceptionnel', c: '#5C7CFA', icon: 'action', noRams: 1, f: [
    { k: 'normalHours', l: 'Delivery within normal hours (7 am – 7 pm)?', t: 'yn', req: 1, noOk: 1 },
    { k: 'ohPermit', l: 'Outside hours permit request done?', t: 'yn', na: 1, req: 1, if: ['normalHours', false] },
    { k: 'ohPermitNo', l: 'Outside Normal Hours Permit Number', t: 'text', if: ['ohPermit', true] },
    { k: 'eta', l: 'Estimated Time of Arrival', t: 'time' },
    { k: 'duration', l: 'Delivery time (time needed on site)', t: 'text', req: 1 },
    { k: 'length', l: 'Length (m)', t: 'num', req: 1 },
    { k: 'width', l: 'Width (m)', t: 'num', req: 1 },
    { k: 'height', l: 'Total height (m)', t: 'num', req: 1 },
    { k: 'weight', l: 'Gross weight (t)', t: 'num', req: 1 },
    { k: 'transporter', l: 'Transport Company', t: 'text' },
    { k: 'driver', l: 'Driver Name', t: 'text', req: 1 },
    { k: 'driverContact', l: 'Driver Contact', t: 'text', req: 1 },
    { k: 'truckPlate', l: 'Truck / Tractor License Plate', t: 'text', req: 1 },
    { k: 'trailerPlate', l: 'Trailer License Plate', t: 'text', req: 1 },
    { k: 'escortRoad', l: 'Road escort vehicle?', t: 'yn', noOk: 1 },
    { k: 'escortName', l: 'Escort Driver Name', t: 'text', req: 1, if: ['escortRoad', true] },
    { k: 'escortContact', l: 'Escort Driver Contact', t: 'text', if: ['escortRoad', true] },
    { k: 'escortPlate', l: 'Escort License Plate', t: 'text', if: ['escortRoad', true] },
    { k: 'siteEscort', l: 'Internal site escort required: in place', t: 'yn', na: 1 },
    { k: 'receiver', l: 'SPC Responsible Receiver (name / email)', t: 'text', req: 1 },
    { k: 'receiverPhone', l: 'Receiver Contact Number', t: 'text', req: 1 },
    { k: 'hvPermit', l: 'Passage & Operations Under High Voltage Lines permit needed?', t: 'yn', req: 1, noOk: 1 },
    { k: 'hvPermitNo', l: 'POHV Permit Number', t: 'text', req: 1, if: ['hvPermit', true] },
    { k: 'liftReady', l: 'Lifting equipment needed and ready?', t: 'yn', na: 1, req: 1, noOk: 1 },
    { k: 'liftEquip', l: 'Equipment Type', t: 'text', req: 1, if: ['liftReady', true] },
    { k: 'liftPermitNo', l: 'Lifting Permit number', t: 'text', if: ['liftReady', true] },
    { k: 'preWalk', l: 'Pre-walk date', t: 'date' }] },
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

export const OBS_ST = { good: PST.ok, improve: '#1565C0', condition: PST.watch, act: PST.bad };
// v5.60 : qualification d'une observation, comme dans Oasis (sujet, niveau de risque, règles vitales, réglé sur place)
export const OBS_RISK = { low: { l: 'Faible', c: '#2E7D32', o: 'Low' }, medium: { l: 'Moyen', c: '#C98A00', o: 'Medium' }, significant: { l: 'Significatif', c: '#D9480F', o: 'Significant' }, high: { l: 'Élevé', c: '#C62828', o: 'High' } };
export const OBS_SPOT = { yes: { l: 'Oui', o: 'Yes' }, no: { l: 'Non', o: 'No' }, na: { l: 'N.A.', o: 'N/A' } };
// règles vitales (Life Saving Rules) telles qu'elles figurent dans l'export Oasis de SAM2 ; libellés anglais d'Oasis conservés
export const OBS_LSR = [
  ['1', 'LSR 1: Working at Height - I protect myself against a fall when working  at height'], ['2', 'LSR 2: Working at Height - I prevent objects from falling'],
  ['3', 'LSR 3: Line of fire - I keep myself out of the line of fire'], ['4', 'LSR 4: Safe mechanical lifting - I plan lifting activities and I control the area'],
  ['5', 'LSR 5: Energy isolation - I verify energy isolation and zero energy before works begin'], ['6', 'LSR 6: Excavation works - I obtain authorization before starting excavation activities'],
  ['7', 'LSR 7: Confined space - I obtain authorisation before entering a confined space'], ['10', 'LSR 10: Driving - I follow the safe driving rules & I drive defensively'],
];
// sujets (« Topic ») d'Oasis, par fréquence sur SAM2
export const OBS_TOPICS = ['Excavation / Soil protection', 'Access & egress', 'Housekeeping', 'Lifting / Rigging', 'PPE', 'Exclusion zone/barricading', 'Traffic management', 'Environmental',
  'Electricity / Energy', 'Site security / access control', 'Light/illumination', 'Hazardous products', 'Working at height', 'Social', 'Welfare', 'Collective Protective Equipment (CPE)',
  'Permit to work', 'Fire protection / Hot works', 'Form work', 'Occupational health', 'Tools/equipment', 'Heavy plant/ Mobile machinery', 'Storage', 'Logistics', 'Signalization/Information'];
export const OBS_ENV = ['Soil and groundwater', 'Air', 'Hazardous waste', 'Non-Hazardous waste', 'Freshwater environment', 'Biodiversity', 'Surroundings', 'Energy'];

export const INC_STAGE_FR = { validate: 'À valider', investigation: 'Enquête', closed: 'Clôturé' };

export const PERM_ST_FR = { pending: 'À approuver', approved: 'Approuvé', refused: 'Refusé', closed: 'Clôturé' };

export const EQ_PST = { registered: PST.ok, due: PST.watch, overdue: PST.bad, out: PST.off, gates: PST.watch, repair: PST.off, scrap: PST.off, recheck: PST.watch };

export const EQ_IC = { 'Fire extinguisher': 'extinguisher', 'First aid material': 'plus', AED: 'plus', 'Fire hose reel': 'extinguisher', 'Fire blanket': 'extinguisher', Lifebuoy: 'lifebuoy' };

export const EQ_FR = { 'Fire extinguisher': 'Extincteurs', 'First aid material': 'Trousses de secours', AED: 'Défibrillateurs', 'Eyewash station': 'Rince-œil', 'Spill kit': 'Kits anti-pollution', 'Fire blanket': 'Couvertures anti-feu', 'Fire hose reel': 'RIA', 'Stretcher and related lifting accessories': 'Brancards', 'Collective gas monitoring device': 'Détecteurs de gaz', 'Fall arrest harness': 'Harnais',
  Excavator: 'Pelle hydraulique', 'Wheel loader': 'Chargeuse', Dumper: 'Dumper', Telehandler: 'Chariot télescopique', Forklift: 'Chariot élévateur', 'Mobile elevating work platform': 'Nacelle élévatrice', Roller: 'Rouleau compresseur', 'Road vehicle': 'Véhicule', Generator: 'Groupe électrogène', Compressor: 'Compresseur', 'Welding machine': 'Poste à souder', 'Concrete mixer': 'Bétonnière', 'Power tool': 'Outillage électroportatif', 'Cordless tool': 'Visseuse / outil sur batterie', 'Angle grinder': 'Meuleuse', 'Cut-off saw': 'Découpeuse', 'Hand tool': 'Outillage à main',
  'Tower crane': 'Grue à tour', 'Mobile crane': 'Grue mobile', 'Crawler crane': 'Grue sur chenilles', 'Loader crane (truck)': 'Grue de camion', Hoist: 'Palan', Winch: 'Treuil', 'Construction hoist': 'Monte-charge de chantier', 'Vacuum lifter': 'Ventouse de levage',
  'Chain sling': 'Élingue chaîne', 'Wire rope sling': 'Élingue câble', 'Webbing sling': 'Élingue sangle', 'Round sling': 'Élingue ronde', Shackle: 'Manille', Hook: 'Crochet', 'Spreader beam': 'Palonnier', 'Lifting clamp': 'Pince de levage', Eyebolt: 'Anneau de levage',
  Scaffold: 'Échafaudage', 'Mobile scaffold tower': 'Échafaudage roulant', Ladder: 'Échelle', 'Step ladder': 'Escabeau', Podium: 'Podium', 'Rope access kit': 'Kit d’accès sur cordes' };
