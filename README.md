# Secret Santa

Mini app web pour organiser un Secret Santa : plusieurs groupes (Adultes, Enfants…), exclusions,
tirage au sort et messages prêts à copier ou à envoyer par WhatsApp.

- Une page statique : `index.html` (HTML + CSS + JS, sans framework ni build).
- Les données sont enregistrées dans le `localStorage` du navigateur.
- Synchronisation optionnelle entre appareils : on choisit un « code de synchro » et on le saisit sur chaque
  appareil. `api/sync.js` (fonction Vercel) stocke alors les groupes dans une base Postgres Neon, sous
  l'empreinte SHA-256 du code. Si deux appareils écrivent en même temps, le premier arrivé l'emporte.
- Après un tirage, chaque personne reçoit 3 liens (`l.html`, servis par `api/links.js`) : écrire anonymement à
  la personne tirée, lire les messages de son Père Noël secret (lecture seule), voir qui elle a tiré. Aucun nom
  n'apparaît dans les messages. Refaire le tirage ou modifier les participants désactive les anciens liens et efface leurs messages.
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
