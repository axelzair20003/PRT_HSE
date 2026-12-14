# Atlas — cahier des charges et ligne de conduite

> À relire **avant chaque modification**. Toute nouvelle fonction doit respecter ce document ; si elle le contredit,
> on met d'abord ce document à jour (avec la raison), puis on code.

## 1. Objectif

Atlas est l'application HSE (santé, sécurité, environnement) d'un chantier de construction : un « mini Oasis » simple,
utilisable sur le terrain par tout le monde, du HSE Manager à l'ouvrier, sur téléphone, tablette et PC, même sans réseau.

Elle remplace les fichiers Excel, les formulaires papier et les envois par e-mail par un seul outil qui :

- enregistre les **observations, audits, actions, incidents, permis de travail, RAMS, plans de levage, matériel, produits dangereux et indicateurs** ;
- fait **circuler les approbations** (signatures dans l'ordre, refus motivé, relance) ;
- place tout sur le **plan du chantier** ;
- produit les **rapports** (PDF, Excel, rapport du mois) sans travail de mise en forme ;
- range automatiquement les fichiers dans le **Drive du chantier** (Google Drive ; SharePoint prévu).

## 2. Règles fixes (non négociables)

1. **Sécurité et droit** : respect du Code du bien-être au travail (Belgique) et de l'ISO 45001 (§ 7.5 : maîtrise des documents
   et des versions). Atlas aide à décider ; il ne signe, n'approuve ni ne clôture jamais à la place d'une personne compétente.
2. **Simplicité d'abord** : un ouvrier doit pouvoir faire une observation en moins d'une minute, avec des gants.
3. **Hors ligne d'abord** : tout se saisit sans réseau ; l'envoi se fait tout seul quand le réseau revient.
4. **Secrets** : aucune clé secrète dans le code ni sur GitHub. Les vraies clés vivent dans les secrets du serveur.
   Fichier `.env` local seulement (voir `.env.example`), jamais envoyé (`.gitignore`). Seule la clé **publique** Supabase est dans l'app.
5. **Confidentialité** : notifications neutres (rien de nominatif sur l'écran verrouillé) ; contrats et prix visibles des seuls créateurs ;
   données personnelles limitées au nécessaire (RGPD).
6. **Pas d'invention** : aucune référence, aucun contact, aucun chiffre inventé ; pas de conseil juridique ou financier.
7. **Rapports professionnels** : les documents produits ne mentionnent jamais l'IA ; l'IA reste une option, jamais nécessaire.
8. **Accès** : sur invitation uniquement ; double authentification obligatoire pour les rôles qui approuvent ou administrent.

## 3. Utilisateurs et droits

- **Créateurs** (propriétaires de l'app) : tout voir et tout régler, y compris l'abonnement et l'IA.
- **Admin d'un projet** : gère son chantier (équipe, entreprises, plan, circuits d'approbation, Drive).
- **Membres** : un **métier** (HSE Manager, HSE, Construction Manager, conducteur, chef d'équipe, ouvrier, grutier, élingueur,
  client, visiteur…) qui donne des droits par défaut, ajustables personne par personne.
- **Comptes sans e-mail** (ouvriers) : identifiant + mot de passe, carte d'accès avec QR code.
- Les droits sont **vérifiés par le serveur** (règles d'accès sur chaque table), jamais seulement cachés à l'écran.

## 4. Modules

| Module | Contenu clé |
|---|---|
| Observations | 4 types, qualification du risque, photos, action corrective obligatoire si le risque n'est pas réglé sur place |
| Audits | grille de notation des sous-traitants, actions liées |
| Actions | responsable, échéance, relances, preuves avant/après |
| Incidents | déclaration, enquête, causes, clôture, PDF |
| Permis de travail | circuit de signatures, PDF, rangement automatique à l'approbation |
| RAMS / plans de levage | document du conducteur (PDF/Word) déposé dans le Drive, verrouillé pendant l'approbation, fiche d'approbation |
| Matériel, produits dangereux | registres, contrôles périodiques, alertes d'échéance |
| Indicateurs, rapport du mois | heures, personnes, taux ; rapport PDF prêt à envoyer |
| Équipe | jusqu'à des milliers de personnes : filtres, groupes, actions en lot, invitations en lot |
| Plan | vue aérienne, zones, épingles par module, filtres |

## 5. Architecture

- **App** : PWA en JavaScript sans framework (`index.html`, `js/`, `css/`), regroupée par `npm run build` (esbuild) dans `js/app.min.js`.
  Hors ligne : IndexedDB (`js/db.js`) + service worker (`sw.js`). Traductions : `i18n/en.json`, `i18n/nl.json` (clé = texte français).
- **Serveur** : Supabase (base Postgres + règles d'accès + stockage des photos + fonctions serveur `supabase/functions/*`).
  Une table `docs` (une ligne par fiche, contenu en JSON) pour la synchronisation hors ligne ; fonctions privées dans le schéma `app_private`.
- **Base lisible (v5.78)** : schéma `atlas` dans Supabase (Table Editor → schéma « atlas ») = une vraie table par type de fiche
  (projets, entreprises, observations, actions, incidents, permis, rams, levages, materiel, produits, audits, communication, indicateurs),
  colonnes en français, synchronisée dans les deux sens avec `docs` (déclencheurs). Modifier une case corrige la fiche dans l'app ;
  chaque case modifiée est notée dans `atlas.journal`. En lecture seule : colonnes calculées, statuts du circuit, documents signés
  (permis, RAMS, levages, indicateurs). Ajout et suppression : dans l'app. Correspondance colonne ↔ champ : `app_private.base_cols`.
  Recalcul complet chaque nuit (03 h 20). Schéma non exposé par l'API.
- **Drive** : la fonction `drive` relie un projet à un dossier Google Drive (autorisation `drive.file` : Atlas ne voit que ses propres fichiers),
  range photos et PDF par fiche ou par mois, ouvre les documents pour les membres sans compte Google, allège les photos de plus de 30 jours.
- **Hébergement** : pages statiques (aujourd'hui GitHub Pages ; prévu : Cloudflare Pages + nom de domaine, dépôt privé).

## 6. Façon de travailler (chaque modification)

1. **Spécifier** : ce qui change, pour qui, pourquoi ; vérifier que c'est conforme à ce document.
2. **Coder** au plus simple, avec un commentaire `vX.Y` sur ce qui change.
3. **Tester** :
   - `npm test` (calculs et règles métier),
   - `npm run smoke` (tous les écrans sur téléphone, tablette debout/couchée et PC, sans erreur ni débordement),
   - `npm run scenarios` (parcours complets avec un faux serveur : connexion, double authentification, Drive, documents…),
   - changements du serveur : d'abord dans une **transaction annulée**.
   **Une modification = au moins un test qui la vérifie** (nouveau fichier dans `test/scenarios/` ou vérification ajoutée).
4. **Montrer** des captures avant de livrer.
5. **Appliquer** (serveur) et **publier** (site) uniquement après accord explicite (« applique », « publie »).
6. Mettre à jour la version (`APP_VERSION`, `CHANGELOG` dans `js/app.js`, cache dans `sw.js`) et ce document si une règle change.

## 7. Lancer en local

```
npm install
npm run dev              # http://localhost:5173 — vrai serveur (connexion normale)
npm run dev -- --local   # sans serveur, données d'exemple dans ce navigateur
npm run test:all         # toute la batterie de tests
```

## 8. Historique

L'historique complet est dans Git (`git log`) et, pour les utilisateurs, dans « Nouveautés » de l'app (`CHANGELOG` dans `js/app.js`).
Les grandes décisions sont notées ici :

- **v5.60–5.61** : observations façon Oasis ; synchronisation par projet et par fenêtre de 3 mois (grands chantiers).
- **v5.62–5.66** : Drive du projet relié en un clic ; file d'attente avec reprises ; rangement par fiche (permis, RAMS, incidents, levages).
- **v5.63–5.64** : annuaire à version (1000+ personnes) ; équipe en lot, cartes d'accès QR.
- **v5.67** : PDF automatique à l'approbation d'un permis et à la clôture d'un incident.
- **v5.68** : document du conducteur (RAMS, levage) dans le Drive, ouvert sans compte Google, verrouillé, fiche d'approbation ; barre du bas à glisser.
- **v5.69** : photos allégées sur Atlas 30 jours après la copie confirmée dans le Drive.
- **v5.77** : cartes de chantier alignées ; scénarios incident, rapport mensuel, cartes de chantier.
- **v5.76** : signatures — seule la personne désignée signe ou refuse (comme le serveur) ; scénario « permis-signatures ». Mises à jour sans rechargement surprise (bouton « Recharger ») ; scénario « mise-a-jour ». Le test de fumée échoue si un écran affiche « Erreur ».
- **v5.75** : hors ligne — bandeau immédiat avec le nombre de saisies gardées, sur une ligne ; scénario « hors-ligne » (saisie sans réseau → envoi automatique au retour).
- **v5.74** : menu de gauche replié (PC) propre — icônes seules, un seul trait entre les groupes ; scénario « menu-replie ».
- **v5.73** : sauvegarde complète de chaque projet dans son Drive chaque dimanche, relue et vérifiée, 12 semaines ; restauration possible côté serveur.
- **v5.80** (serveur) : connecteur — questions posées avec des boutons à toucher (Oui / Non / N/A, options exactes, dates, zones du plan, entreprise, RAMS), en petites étapes ; texte à écrire seulement pour les noms, numéros et la description.
- **v5.79** (serveur) : connecteur Claude — `questions_permis` (types et questions du formulaire, lus comme dans l'app) et `preparer_permis` (brouillon seulement : l'envoi et les signatures restent dans l'app) ; types de permis générés par `npm run build` ; test `test/mcp.test.mjs`.
- **v5.78** (serveur) : tables lisibles et modifiables dans Supabase (schéma « atlas »), journal des cases modifiées ; remplacent les vues en lecture seule de la v5.72.
- **v5.72** : base lisible (schéma « vues » dans Supabase, 15 vues en français), index reconstruits, annuaire et droits durcis.
- **v5.71** : plan épuré (une seule barre, panneau caché s'il est vide, commandes tactiles discrètes).
- **v5.70** : cahier des charges, `.env`, lancement local, scénarios de test automatiques, tablette testée, message clair si un compte est bloqué.
