# Référentiel de validation — candidat V1.0

Statut : candidat, non certifié. La décision de livraison exige des preuves de test, pas seulement un nombre de tests réussis.

| ID | Exigence / critère mesurable | Preuve de validation | Limite |
|---|---|---|---|
| DATA-01 | Une réponse invalide ne doit pas être interprétée comme une collecte réussie | test_invalid_api_response_is_not_a_success, test_invalid_event_item_is_not_success | Fixtures locales |
| DATA-02 | Une donnée de plus de 24 h doit être exclue | test_expired_snapshot_is_excluded_but_retained, navigateur | Horloge du système supposée correcte |
| DATA-03 | Un échec ne doit pas avancer la date de dernier succès | test_failed_collection_keeps_cache_without_marking_fresh | Fixtures locales |
| DATA-04 | Les structures internes invalides ne doivent pas remplacer la dernière version chargée | tests/browser-smoke.cjs : nested entries | Champs consommés uniquement |
| QUOTA-01 | Préserver la réserve configurée lors des collectes simulées | test_budget_and_reserve, test_reserve_stops_before_collection | Pas de garantie si le fournisseur facture autrement |
| QUOTA-02 | Ne pas appeler la collecte si le quota est inconnu | test_unknown_quota_stops_before_collection | Fixture locale |
| QUOTA-03 | Arrêter les appels suivants après HTTP 429 | test_rate_limit_stops_further_requests_and_retains_cache | Fixture locale |
| SEC-01 | Ne pas publier les corps bruts des erreurs HTTP ni le secret simulé | test_http_error_does_not_expose_body, test_secret_does_not_appear_in_public_failure | Pas d'audit complet de l'historique Git |
| SEC-02 | Les données textuelles hostiles restent du texte | navigateur : hostile fixture | Pas un test de pénétration exhaustif |
| SEC-03 | La politique CSP bloque un script inline injecté | navigateur : CSP probe | Styles inline autorisés |
| PRIV-01 | L'utilisateur peut effacer les valeurs stockées localement | navigateur : local settings deletion | Stockage du navigateur uniquement |
| REL-01 | Les cinq fichiers essentiels sont vérifiés avant publication | tests/test_release_integrity.py | Pas de signature externe |
| REL-02 | Une copie locale de restauration est vérifiable après suppression de l'original | test_restore_separate_directory | Pas de restauration réelle de GitHub |
| REL-03 | Un fichier modifié/manquant ou des métadonnées incohérentes sont rejetés | tests/test_release_integrity.py | Empreintes et manifeste dans la même archive |
| UI-01 | Les tests passent sur Chromium et WebKit simulé | tests/browser-smoke.cjs | Pas de terminal mobile physique |
| UI-02 | Chargement/rendu de 350 et 1 000 entrées sous 15 secondes sur CI | tests/browser-smoke.cjs | Aucun engagement sur les performances du moteur |
| CALC-01 | Cohérence des montants et des scénarios sur fixtures symétriques | tests/browser-smoke.cjs | Ni preuve d'optimalité ni validation des règles externes |
| OPS-01 | Historique borné à 70 entrées | test_history_is_bounded_even_after_failure | Cache évictable |
| OPS-02 | Cache illisible traité sans plantage sur fixture | test_corrupted_cache_and_unavailable_service | Pas une sauvegarde hors hébergeur |
| DEP-01 | Inventaire et audit des dépendances résolues dans un environnement isolé | Dependency audit workflow | Base d'avis connue, non exhaustive ; versions résolues distinctes de production |
| ADMIN-01 | Protection administrative de main | Vérification manuelle GitHub | NON VÉRIFIÉ |
| BACKUP-01 | Restauration réelle d'une archive hors GitHub | Exercice manuel | NON RÉALISÉ |

## Critères de passage
- Tests Python, contrôles syntaxiques et suites navigateur verts sur le commit candidat.
- Audit des dépendances terminé sans alerte bloquante ni erreur de l'outil ; examiner les versions effectivement résolues.
- Déploiement confirmé et manifeste vérifié ; archive de livraison téléchargeable.
- Toute exigence non vérifiée doit rester explicitement ouverte. Aucune prétention de certification, de sécurité absolue ni de résultat financier garanti.
- Aucun changement des fréquences de collecte, de la logique métier ou du budget dans ce référentiel.

## Validation par version
Consigner le SHA de la branche, le lien du workflow, les résultats des tests, les écarts acceptés et les limites. Un résultat sur un ancien SHA n'est pas une preuve de conformité du nouveau SHA.
