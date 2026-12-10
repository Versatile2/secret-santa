# Secret Santa

Mini app web pour organiser un Secret Santa : plusieurs groupes (Adultes, Enfants…), exclusions,
tirage au sort et messages prêts à copier ou à envoyer par WhatsApp.

- Une page statique : `index.html` (HTML + CSS + JS, sans framework ni build).
- Les données sont enregistrées dans le `localStorage` du navigateur.
- Espace organisateur verrouillé : un « code admin » (8 caractères min.) est demandé à chaque ouverture. Le même
  code, saisi sur un autre appareil, y ramène les groupes. `api/sync.js` (fonction Vercel) stocke alors les groupes dans une base Postgres Neon, sous
  l'empreinte SHA-256 du code. Si deux appareils écrivent en même temps, le premier arrivé l'emporte.
- Après un tirage, chaque personne reçoit le lien de sa page perso (`l.html`, servie par `api/page.js`). À la
  première visite elle choisit un code à 4 chiffres, redemandé ensuite. Trois onglets : son tirage, une
  conversation anonyme avec la personne tirée, une conversation avec son Père Noël secret (aucun nom affiché).
  Le code n'est ni envoyé ni stocké en clair : le navigateur n'en transmet qu'une empreinte SHA-256, que le
  serveur re-hache avec un sel et un secret (`PIN_PEPPER`).
  5 essais de code, puis 15 min d'attente ; 10 échecs bloquent la page jusqu'à réinitialisation par l'organisateur.
  Refaire le tirage ou modifier les participants désactive les anciennes pages et efface leurs messages.
- Récap du tirage pour l'organisateur (masqué par défaut) et historique des tirages par groupe, flouté par défaut, pour vérifier plus tard qui offre à qui.
- Côté organisateur, tout est flouté par défaut pour ne pas voir qui a tiré qui.

## Utilisation

Ouvrir `index.html` dans un navigateur, ou servir le dossier :

```sh
python3 -m http.server 8000
```

La synchronisation et les liens ont besoin de `/api/*`, donc du site déployé (ou de `vercel dev` avec `DATABASE_URL`).

## Déploiement

Site statique hébergé sur Vercel (framework « Other », pas de commande de build, sortie = racine).
Chaque push sur `main` redéploie. La base Neon `secret-santa-db` fournit `DATABASE_URL` au projet.
