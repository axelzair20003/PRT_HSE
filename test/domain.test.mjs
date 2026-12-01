// Règles métier pures (js/domain.js) : listes identiques à Oasis, statuts, lecture du CSV Oasis.
import assert from 'node:assert/strict';
import * as D from '../js/domain.js';
let n = 0; const t = (name, fn) => { fn(); n++; };

t('sous-types d’incident = Oasis', () => {
  assert.equal(D.INC_SUBTYPES.Injury.length, 7); assert.equal(D.INC_SUBTYPES.Environmental.length, 10);
  assert.equal(D.INC_SUBTYPES.Security.length, 11); assert.equal(D.INC_SUBTYPES.Social.length, 6);
  assert.ok(!D.INC_SUBTYPES.Fire && !D.INC_SUBTYPES['Near Miss']);
});
t('classification des blessures = ordre Oasis', () => assert.deepEqual(D.INJ_CLASS.map(x => x.match(/\((\w+)\)/)[1]), ['FAT', 'LTI', 'RWC', 'MTI', 'FAI', 'NTI']));
t('produits dangereux : 4 stages et reprise des anciennes fiches', () => {
  assert.equal(D.CH_STAGES.length, 4);
  assert.equal(D.chStage({ approved: true }), 'Validated'); assert.equal(D.chStage({ approved: false }), 'Rejected For Use');
  assert.equal(D.chStage({}), 'SDS to be reviewed'); assert.equal(D.chStage({ stage: 'Under HSE Assessment' }), 'Under HSE Assessment');
  assert.ok(D.CH_STAGES.every(s => D.CH_ST_C[s]));
});
t('communication : 4 types Oasis, anciens types repris, durées 1/4 h → 40 h', () => {
  assert.deepEqual(Object.keys(D.EVENT_TYPES), ['training', 'meeting', 'comm', 'award']);
  assert.equal(D.evNorm({ type: 'toolbox' }).type, 'comm'); assert.equal(D.evNorm({ type: 'kickoff' }).type, 'training');
  assert.equal(D.evNorm({ type: 'meeting' }).mode, 'register');
  assert.equal(D.EV_DUR[0], '1/4 h'); assert.equal(D.EV_DUR.at(-1), '40 h'); assert.equal(D.EV_DUR.length, 43);
});
t('couleur d’état d’un score PRT', () => {
  assert.equal(D.pctState(0.85), D.PST.ok); assert.equal(D.pctState(0.6), D.PST.watch); assert.equal(D.pctState(0.2), D.PST.bad); assert.equal(D.pctState(null), D.PST.none);
});
t('lecture CSV Oasis (guillemets, virgules, retours à la ligne, point-virgule)', () => {
  assert.deepEqual(D.parseCSV('﻿a,b\n"x, y","l1\nl2"\n'), [['a', 'b'], ['x, y', 'l1\nl2']]);
  assert.deepEqual(D.parseCSV('a;b;c\n1;"2;3";4'), [['a', 'b', 'c'], ['1', '2;3', '4']]);
  assert.deepEqual(D.parseCSV('a\n"il dit ""ok"""'), [['a'], ['il dit "ok"']]);
});
t('boucle d’approbation des permis : 4 étapes', () => assert.equal(D.PERMIT_STEPS.length, 4));
t('secteurs du plan', () => assert.deepEqual(D.SECTORS, ['Nord', 'Ouest', 'Bâtiment', 'Est', 'Sud']));
console.log(`${n} tests métier OK`);
