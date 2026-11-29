# Notifications de messagerie

Les notifications `message` et `group_message` sont lues depuis la table `notifications` existante ; le frontend n'en crée aucune. Le flux Realtime est filtré par `user_id` et respecte les politiques Supabase existantes. Les états `read` restent persistés dans Postgres, afin que le compteur et les notifications lues se mettent à jour sur les autres appareils.

Le son est désactivé par défaut et peut être activé depuis la page Notifications. Cette préférence est locale à l'appareil. Les bannières n'affichent pas le contenu privé du message et sont supprimées lorsque la conversation correspondante est déjà ouverte au premier plan.

Le navigateur enregistre `public/sw.js` pour afficher les Web Push reçues en arrière-plan et router leur clic vers le message ou contenu exact. Si un onglet Kladriva Post est visible, le Service Worker laisse l'alerte au flux Realtime afin d'éviter une deuxième alerte système.

L'infrastructure distante existante utilise `push_subscriptions`, `push_deliveries`, `claim_push_deliveries` et la fonction planifiée `push-dispatcher`. Le code source versionné du dispatcher est `supabase/functions/push-dispatcher/index.ts`. La migration incrémentale `008_mention_suggestions_and_push.sql` ajoute la préférence par appareil `mentions`, l'autorisation de recherche paginée et les vérifications d'accès au contenu avant claim.

La migration 008 et le code du dispatcher sont préparés localement seulement : ils n'ont pas été appliqués ni déployés. Ne jamais réexécuter la migration 007 déjà appliquée. Les secrets VAPID et le token du dispatcher restent exclusivement dans les secrets Supabase. L'aperçu du contenu est désactivé par défaut ; l'utilisateur peut l'autoriser séparément pour chaque appareil. Sans cette autorisation, les Push n'incluent pas le texte des conversations ou publications.

Après migration et déploiement contrôlés, vérifier sur Preview deux comptes réels, une mention privée et de groupe, les préférences désactivées, le navigateur en arrière-plan, les événements dupliqués entre onglets et la révocation d'accès avant livraison.
