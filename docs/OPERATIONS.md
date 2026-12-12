# Exploitation et assurance qualité

## Architecture et frontières
- Site statique GitHub Pages : lecture du fichier publié, aucune clé API dans le navigateur.
- Collecte Python : accès au fournisseur via le secret GitHub Actions `THE_ODDS_API_KEY`. Ne jamais copier ce secret dans le dépôt, un ticket ou une capture.
- Cache GitHub Actions : snapshots par compétition, historique borné et date du dernier succès.
- Tests hors ligne : fixtures locales, contrôles Python et Chromium/WebKit. Aucun accès au fournisseur pendant les tests.
- La simulation iPhone ne remplace pas un test sur un iPhone physique.

## Contrôles de livraison
1. Créer une branche et ouvrir une pull request.
2. Examiner les changements et exécuter Browser quality checks (tests Python + navigateurs).
3. Ne fusionner que si les contrôles sont verts. Les règles de protection de branche doivent être configurées séparément dans GitHub si disponibles.
4. Le workflow de publication est déclenché uniquement manuellement. Les changements de code déclenchent les contrôles hors ligne séparés, sans requête fournisseur.
5. Le job de publication dispose des permissions nécessaires à Pages ; le job de construction ne détient pas le jeton OIDC de publication.

## Traçabilité
- `data/build.json` : commit, identifiant et tentative du workflow, heure de construction, nombre de lignes d'événements, taille et empreinte SHA-256 du JSON publié.
- `data/odds.json` : dernier succès, dernière tentative, fraîcheur par compétition et historique.
- Les heures de collecte et celles transmises par les sources externes sont distinctes.
- Il n'existe plus de prochain scan programmé.

## Incident et reprise
| Incident | Diagnostic | Action |
|---|---|---|
| Tests rouges | Examiner le premier test en échec | Ne pas fusionner ; corriger sur une branche |
| Échec de publication | Examiner les jobs build/deploy | Conserver la version Pages précédente ; corriger avant nouvelle publication |
| API 401/403 | Vérifier le secret et les droits côté fournisseur | Ne pas multiplier les tentatives |
| API 429/quota inconnu | Vérifier le quota dans le tableau de bord fournisseur | Ne pas relancer tant que la cause est inconnue |
| Erreur temporaire | Vérifier le dernier succès et le cache | Laisser les garde-fous agir ; ne pas multiplier les requêtes |
| Régression après fusion | Identifier le commit dans build.json | Préparer un revert par PR et exécuter les contrôles avant livraison |
| Données malformées | Consulter les logs et comparer les dates | Ne pas considérer une réponse invalide comme fraîche |
| Suspicion de fuite de secret | Examiner les logs et l'historique | Révoquer et remplacer la clé chez le fournisseur ; ne pas seulement supprimer le fichier |

## Vérifications locales
```sh
python3 -m unittest discover -s scripts -p 'test_fetch_odds.py'
node --check site/app.js
node --check site/odds-freshness.js
```
Les tests navigateur utilisent un serveur HTTP local et des réponses fictives. Ne jamais utiliser un appel réel au fournisseur pour les tests de régression.

## Limites connues
- Les contrôles mathématiques sur jeux fictifs ne constituent pas une preuve d'optimalité globale.
- Les conditions externes, les changements de prix et les règles de règlement ne sont pas certifiés par l'application.
- Le nombre de compétitions et les délais de collecte dépendent du quota et de la disponibilité de l'API.
- Le cache Actions est opportuniste : il peut être évincé et ne constitue pas une sauvegarde permanente.
- Les dépendances et actions externes ne sont pas intégralement verrouillées par empreinte. Les tests de performance et l'audit externe de sécurité restent à effectuer.
- Le dépôt et le site Pages sont publics. `noindex` ne constitue pas un contrôle d'accès.

## Protection du client et confidentialité
- Le document définit une politique CSP restrictive : scripts et connexions de même origine, aucun objet ni formulaire réseau, aucune base URL externe. Les styles inline restent permis pour l’interface existante. Une protection complète contre toutes les injections n’est pas garantie par cette politique.
- Les champs consommés par le navigateur sont validés avant remplacement des données chargées : identifiants uniques, dates, tableaux, compteurs, prix numériques finis et structures internes. Une réponse invalide ne doit pas écraser la dernière version en mémoire.
- Le navigateur stocke les montants localement. Le contrôle de confidentialité permet de supprimer la clé locale et de réinitialiser les montants et résultats affichés. L’accès à un stockage indisponible ne doit pas bloquer l’application.
- La sauvegarde distincte du cache, l’audit des dépendances transitives et les règles administratives de protection de branche restent à réaliser.

## Archive de livraison et vérification de restauration
- Chaque nouvelle livraison produit un manifeste des cinq fichiers publics essentiels avec leurs tailles et empreintes SHA-256. La publication échoue si la vérification locale détecte une incohérence.
- Un artefact nommé `public-release-<run_id>-<run_attempt>` conserve ces cinq fichiers et le manifeste pendant sept jours, séparément du cache de collecte. Aucun secret, fichier de cache ni montant enregistré dans le navigateur n’est inclus. Le dépôt étant public, ces artefacts ne doivent contenir que des fichiers déjà destinés à la publication. Un échec de l’archivage est signalé sans bloquer la livraison.
- Pour vérifier une restauration, télécharger et extraire l’artefact dans un dossier isolé, puis lancer depuis une copie du dépôt : `python scripts/release_integrity.py verify --root <dossier_extrait>`. Ne pas republier automatiquement une archive ancienne ; elle conserve ses dates d’origine et peut être périmée.
- Les tests hors ligne vérifient la copie dans un dossier distinct, la perte d’un fichier, la modification du JavaScript, l’altération du JSON et l’incohérence du manifeste. Le test d’une restauration depuis un artefact réel reste distinct.
- Limites : cette archive dépend encore de GitHub, ne reconstitue pas le cache complet et ne constitue pas une sauvegarde indépendante du fournisseur d’hébergement. Une empreinte stockée avec les fichiers détecte une corruption, mais ne prouve pas l’authenticité face à un attaquant qui peut modifier le manifeste.

## Actualisation à la demande
- Le bouton appelle le serveur Render existant, qui authentifie un code partagé puis déclenche le workflow GitHub Pages. Aucun secret GitHub ni fournisseur dans le navigateur.
- Configurer sur Render `FREEBET_GITHUB_TOKEN` (jeton finement limité à ce dépôt, Actions lecture/écriture) et `FREEBET_REFRESH_CODE` (code privé d'au moins 16 caractères). Ne pas transmettre ces valeurs dans le dépôt.
- Une exécution manuelle consomme au maximum 5 crédits disponibles, sans réserve. Aucun scan programmé ni scan sur push : seuls les lancements manuels déclenchent la collecte et la publication. La première publication du nouveau bouton doit être lancée manuellement depuis GitHub Actions. Le quota réel est vérifié côté collecteur à chaque exécution ; à zéro, aucun appel de cotes payant.
- Le bouton attend une nouvelle publication ; il ne promet pas une mise à jour instantanée. Le code est partagé hors du site. Les crédits affichés datent du dernier contrôle.
