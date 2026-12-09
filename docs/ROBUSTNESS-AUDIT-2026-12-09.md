# Audit de robustesse — 9 décembre 2026

Périmètre : lecture du code et tests sur fixtures locales, sans utilisation du service externe. Ne constitue pas un audit indépendant de cybersécurité ni une certification de l'application.

## Couverture ajoutée
- Perte/corruption du cache et indisponibilité du service.
- Clé absente, quota inconnu, réserve minimale, réponse HTTP 429.
- Conservation du dernier succès et arrêt des requêtes après limitation.
- Bornage de l'historique et masquage d'une valeur secrète simulée.
- Chargement et rendu de 350 et 1 000 événements fictifs, 40 compétitions et 70 entrées d'historique sur Chromium et WebKit.
- Mesure du temps de rechargement et de rendu sur les runners CI : le seuil de 15 secondes détecte une régression grossière, sans constituer un engagement de performance sur un appareil réel.

## Constatations de revue
| Risque | Constat | Suite à envisager |
|---|---|---|
| Dépendances | Actions épinglées sur des SHA ; Playwright épinglé par version ; NumPy installé sans verrou complet | Inventaire et fichier de verrouillage ; audit des avis de sécurité |
| Publication | Dépôt et site publics ; données de santé du scanner et quota exposés | Vérifier explicitement les données publiables et l'absence de secrets |
| Reprise | Cache Actions évictable ; les tests simulent son absence | Vérifier la restauration d'une sauvegarde distincte dans un environnement isolé |
| Client | Validation de la structure racine du JSON, pas de schéma profond complet | Tests de structures internes corrompues et traitement défensif |
| Confidentialité locale | Les montants sont enregistrés dans localStorage | Documenter l'usage sur navigateur partagé et prévoir l'effacement |
| Protection de branche | Contrôles de livraison intégrés ; règle GitHub administrative non vérifiée | Configurer les checks requis et interdire les pushes directs si possible |
| Calcul | Tests sur fixtures symétriques et scénarios ; heuristique du mode 21 | Ne pas assimiler couverture des tests à une preuve d'optimalité |
| Performance | Test de chargement des données ; pas de benchmark complet du moteur | Mesurer séparément sur appareils réels sans données de production |

## Lecture des résultats
Les logs du workflow Browser quality checks indiquent les mesures et les résultats des tests. Le nombre de tests réussis ne mesure pas un pourcentage global de robustesse. Aucun changement de fréquence, de quota ou d'algorithme de calcul n'est inclus dans cette modification.
