# Secret Santa

Mini app web pour organiser un Secret Santa : plusieurs groupes (Adultes, Enfants…), exclusions,
tirage au sort et messages prêts à copier ou à envoyer par WhatsApp.

- Un seul fichier statique : `index.html` (HTML + CSS + JS, sans framework ni build).
- Aucun backend : tout est enregistré dans le `localStorage` du navigateur.
- Les messages sont floutés par défaut pour que l'organisateur ne voie pas qui a tiré qui.

## Utilisation

Ouvrir `index.html` dans un navigateur, ou servir le dossier :

```sh
python3 -m http.server 8000
```

## Déploiement

Site statique hébergé sur Vercel (framework « Other », pas de commande de build, sortie = racine).
Chaque push sur `main` redéploie.
