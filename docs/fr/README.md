# 🔐 2FA

Hébergez votre propre application d’authentification open source complète (Web + extension navigateur + AI Agent) sans serveur sur Cloudflare Workers. Remplissez les codes automatiquement dans le navigateur, consultez-les hors ligne sur mobile et connectez vos agents IA grâce au serveur MCP Streamable HTTP distant et à l’API REST intégrés, via des jetons révocables à privilèges minimaux qui n’exposent pas les secrets bruts par défaut.

**[Déployer en un clic](https://deploy.workers.cloudflare.com/?url=https://github.com/wuzf/2fa) · [Démo](https://2fa-dev.wzf.workers.dev) · [Guide](#guide) · [Essayer les thèmes en ligne](https://2fa-themes.pages.dev/)**

Mot de passe de la démo `2fa-Demo.` · Ne saisissez jamais de clés réelles dans la démo.

![Vue par défaut sur ordinateur et thème Cupertino sombre sur mobile](../images/overview.webp)

![Version](https://img.shields.io/github/package-json/v/wuzf/2fa?label=version)
![License](https://img.shields.io/badge/license-MIT-green)
![Platform](https://img.shields.io/badge/platform-Cloudflare%20Workers-orange)

<!-- README_LANGUAGE_NAV_START -->

[English](../../README.md) · [简体中文](../zh-CN/README.md) · [繁體中文](../zh-TW/README.md) · [日本語](../ja/README.md) · [한국어](../ko/README.md) ·
[Deutsch](../de/README.md) · **[Français](README.md)** · [Español](../es/README.md) · [Português (Brasil)](../pt-BR/README.md) · [Italiano](../it/README.md) ·
[Русский](../ru/README.md) · [Türkçe](../tr/README.md) · [Bahasa Indonesia](../id/README.md) · [Tiếng Việt](../vi/README.md) · [ไทย](../th/README.md)

<!-- README_LANGUAGE_NAV_END -->

<a name="community-themes"></a>

## Thèmes

|                                           [Cupertino](https://github.com/wuzf/2fa-theme-cupertino)                                            |                                          [Linear Slate](https://github.com/wuzf/2fa-theme-linear)                                          |                                             [Glassmorphism](https://github.com/wuzf/2fa-theme-glassmorphism)                                              |
| :-------------------------------------------------------------------------------------------------------------------------------------------: | :----------------------------------------------------------------------------------------------------------------------------------------: | :-------------------------------------------------------------------------------------------------------------------------------------------------------: |
| [![Cupertino](https://raw.githubusercontent.com/wuzf/2fa-theme-cupertino/main/preview.webp)](https://2fa-themes.pages.dev/#cupertino-for-2fa) | [![Linear Slate](https://raw.githubusercontent.com/wuzf/2fa-theme-linear/main/preview.webp)](https://2fa-themes.pages.dev/#linear-for-2fa) | [![Glassmorphism](https://raw.githubusercontent.com/wuzf/2fa-theme-glassmorphism/main/preview.webp)](https://2fa-themes.pages.dev/#glassmorphism-for-2fa) |

|                                         [Pixel](https://github.com/wuzf/2fa-theme-pixel)                                          |                                           [Neon Vault](https://github.com/wuzf/2fa-theme-cyberpunk)                                            |                                          [Sketch](https://github.com/wuzf/2fa-theme-sketch)                                          |
| :-------------------------------------------------------------------------------------------------------------------------------: | :--------------------------------------------------------------------------------------------------------------------------------------------: | :----------------------------------------------------------------------------------------------------------------------------------: |
| [![Pixel](https://raw.githubusercontent.com/wuzf/2fa-theme-pixel/main/preview.webp)](https://2fa-themes.pages.dev/#pixel-for-2fa) | [![Neon Vault](https://raw.githubusercontent.com/wuzf/2fa-theme-cyberpunk/main/preview.webp)](https://2fa-themes.pages.dev/#cyberpunk-for-2fa) | [![Sketch](https://raw.githubusercontent.com/wuzf/2fa-theme-sketch/main/preview.webp)](https://2fa-themes.pages.dev/#sketch-for-2fa) |

Ce ne sont que quelques thèmes de la communauté ; le [catalogue des thèmes de la communauté](https://github.com/wuzf/2fa-theme-mytheme) les présente tous.

## Fonctionnalités principales

- Génération automatique de codes TOTP/HOTP · Ajout de clés par lecture de QR code, reconnaissance d’image, capture d’écran collée ou glisser-déposer
- Importation en masse depuis Google Authenticator, Aegis, 2FAS, Bitwarden, etc. · Exportation multiformat (TXT/JSON/CSV/HTML/QR codes de migration Google)
- Sauvegarde et restauration automatiques · Synchronisation des sauvegardes distantes via WebDAV/S3/OneDrive/Google Drive
- Serveur MCP natif et intégration AI Agent (`POST /mcp`, protocole `2025-03-26`) · Jetons Agent révocables à moindre privilège (5 options de gestion), API REST et mode Agent Token de l’extension

L’application web, les extensions de navigateur, la configuration initiale, les pages OTP publiques, les messages de l’API et les documents de sauvegarde prennent en charge le chinois simplifié, le chinois traditionnel, l’anglais, le japonais, le coréen, l’allemand, le français, l’espagnol, le portugais (Brésil), l’italien, le russe, le turc, l’indonésien, le vietnamien et le thaï. L’interface suit la langue du navigateur ou une sélection manuelle ; l’anglais est utilisé si la langue du navigateur n’est pas prise en charge. Les sauvegardes CSV/HTML peuvent être importées quelle que soit la langue de l’interface.

## 🧩 Extension de navigateur

Installer 2FA Verification Assistant : **[Chrome Web Store](https://chromewebstore.google.com/detail/2fa-%E9%AA%8C%E8%AF%81%E5%8A%A9%E6%89%8B/lifeiloiefdlbohelpjajdbopeocalhl)** · **[Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/kmchncmoddhdlbpfoejeahdjhieghklm)** · **[Firefox Add-ons](https://addons.mozilla.org/zh-CN/firefox/addon/2fa-%E9%AA%8C%E8%AF%81%E5%8A%A9%E6%89%8B/)**.

Ouvrez le lien d’installation dans le navigateur correspondant. Après l’installation, saisissez l’URL de votre instance 2FA auto-hébergée dans les paramètres de l’extension, puis connectez-vous à cette instance dans le même navigateur pour afficher, copier et saisir les codes TOTP. Le remplissage automatique nécessite une autorisation pour chaque site Web, que vous pouvez accorder la première fois que vous y saisissez un code. L’extension nécessite une instance déployée de ce projet et son interface prend en charge les 15 langues indiquées ci-dessus. Firefox sur ordinateur et Android nécessite la version 153 ou ultérieure et des onglets normaux ; les onglets de conteneur sur ordinateur et les onglets privés sur les deux plateformes ne sont pas pris en charge. Firefox pour Android est pris en charge à partir de la version 1.2.0 de la boutique de modules, mais n’a pas encore été testé sur un appareil physique. Firefox pour Android ne propose pas de raccourcis clavier pour les extensions.

[Guide d’installation et d’utilisation](../BROWSER_EXTENSION.md) · [Politique de confidentialité Chrome / Edge](../../extension/PRIVACY.md) · [Politique de confidentialité Firefox](../../extension/PRIVACY_FIREFOX.md) (en chinois)

## 📸 Captures d’écran

|                   Ordinateur                    |                   Tablette                   |                   Mobile                   |
| :---------------------------------------------: | :------------------------------------------: | :----------------------------------------: |
| ![Ordinateur](../images/screenshot-desktop.png) | ![Tablette](../images/screenshot-tablet.png) | ![Mobile](../images/screenshot-mobile.png) |

## 🚀 Déploiement rapide

### Déploiement en un clic (recommandé)

[![Déployer sur Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/wuzf/2fa)

> Le déploiement en un clic est recommandé. Tous les utilisateurs doivent effectuer les mises à jour sur leur installation existante via le workflow **Sync Upstream**. Ne mettez pas à jour en supprimant le Worker, en supprimant le dépôt ou en réinstallant.

1. Cliquez sur le bouton ci-dessus, connectez-vous avec GitHub et accordez l’autorisation.
2. Connectez-vous à votre compte Cloudflare, cliquez sur **Deploy** et attendez la fin du déploiement. Le stockage KV est créé automatiquement.
3. Ouvrez l’URL Workers fournie par Cloudflare, **définissez votre mot de passe administrateur** et commencez à utiliser l’application.

> La compilation automatique Git utilise directement le fichier `wrangler.toml` du dépôt. La configuration actuelle déclare explicitement `SECRETS_KV`. Wrangler crée automatiquement le KV nécessaire au premier déploiement, puis réutilise la ressource liée au Worker actuel lors des déploiements suivants.
> Si vous configurez manuellement les commandes de compilation Git dans le tableau de bord Cloudflare, **utilisez `npm run deploy` comme commande de déploiement, plutôt que directement `npx wrangler deploy`**, afin de conserver l’injection des informations de version et de rester cohérent avec le point d’entrée de déploiement par défaut du dépôt.

#### Recommandation : activer le chiffrement des données

Après le déploiement, ajoutez un Secret `ENCRYPTION_KEY` dans **Cloudflare Dashboard → Worker → Settings → Variables** :

```bash
# Generate encryption key (choose one)
openssl rand -base64 32
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

> `ENCRYPTION_KEY` est la clé maîtresse permettant de déchiffrer les données existantes. **Il est recommandé de la configurer**, à condition d’enregistrer immédiatement sa valeur d’origine dans un gestionnaire de mots de passe, une sauvegarde hors ligne ou un autre emplacement sûr.
>
> Si vous ne pouvez pas garantir la conservation de la valeur d’origine, **mieux vaut ne pas la configurer que la configurer puis la perdre** :
>
> - Une fois configurée : la liste des clés, les sauvegardes automatiques et les identifiants WebDAV/S3/OneDrive/Google Drive sont tous chiffrés.
> - En cas de perte : Cloudflare ne réaffiche pas la valeur d’origine ; les données chiffrées existantes et les sauvegardes chiffrées ne peuvent plus être lues ni restaurées.
> - Comportement actuel : lorsque des données chiffrées sont détectées mais que `ENCRYPTION_KEY` est absente, le système bloque les lectures et les écritures pour éviter d’écraser accidentellement les anciennes données.

#### Mises à jour de version

Le déploiement en un clic crée un dépôt indépendant, et non un fork. Les mises à jour s’effectuent sur l’installation existante via le workflow **Sync Upstream**.

> ⚠️ **Sauvegardez toujours vos données avant une mise à jour** : avant de mettre à jour la version, exportez vos données actuelles via **Exportation en masse** ou **Restaurer la configuration → Exporter la sauvegarde**, afin d’éviter toute perte de données en cas d’échec.

1. Ouvrez le dépôt 2fa créé sur votre compte GitHub lors du déploiement en un clic.
2. Accédez à **Actions** → **Sync Upstream**.
3. Cliquez sur **Run workflow**, conservez la branche amont par défaut `main`, puis lancez une nouvelle exécution.
4. Attendez la fin de la synchronisation et du déploiement automatique de Cloudflare, puis actualisez l’application.

Le workflow conserve automatiquement le nom du Worker, les liaisons KV et les paramètres courants de déploiement de votre dépôt, puis redéploie **le même Worker**. Les fichiers de workflow existants dans votre dépôt sont également conservés.

> **Si Sync Upstream est absent** : le déploiement en un clic ne copie pas `.github/workflows` lors de l'import du dépôt ; un nouveau dépôt ne contient donc aucun workflow et a besoin de ce point d'entrée avant la première mise à jour. Remplacez `OWNER/REPO` dans le lien ci-dessous par votre dépôt (par exemple `alice/2fa`) et ouvrez-le dans le navigateur. GitHub remplit le nom et le contenu du fichier ; cliquez sur **Commit changes** :
>
> ```text
> https://github.com/OWNER/REPO/new/main?filename=.github/workflows/sync-upstream.yml&value=%23%20Save%20as%20.github%2Fworkflows%2Fsync-upstream.yml%20in%20your%20repository.%0A%23%20The%20upgrade%20steps%20come%20from%20wuzf%2F2fa%2C%20so%20this%20file%20never%20needs%20updating.%0Aname%3A%20Sync%20Upstream%0A%0Aon%3A%0A%20%20workflow_dispatch%3A%0A%20%20%20%20inputs%3A%0A%20%20%20%20%20%20upstream_ref%3A%0A%20%20%20%20%20%20%20%20description%3A%20Upstream%20branch%20or%20tag%20to%20sync%0A%20%20%20%20%20%20%20%20required%3A%20false%0A%20%20%20%20%20%20%20%20default%3A%20main%0A%0Apermissions%3A%0A%20%20contents%3A%20write%0A%0Ajobs%3A%0A%20%20sync%3A%0A%20%20%20%20uses%3A%20wuzf%2F2fa%2F.github%2Fworkflows%2Fsync-upstream.yml%40main%0A%20%20%20%20with%3A%0A%20%20%20%20%20%20upstream_ref%3A%20%24%7B%7B%20inputs.upstream_ref%20%7D%7D%0A
> ```
>
> Vous pouvez aussi créer `.github/workflows/sync-upstream.yml` vous-même et copier son contenu depuis <https://github.com/wuzf/2fa/blob/main/.github/sync-upstream-entry.yml>. Ce point d'entrée ne fait que quelques lignes ; les étapes de mise à jour viennent du dépôt d'origine, il n'a donc jamais besoin d'être modifié. Suivez ensuite les étapes de mise à jour ci-dessus.

> **Si une mise à jour précédente a échoué avec `without workflows permission`** : une fois le correctif publié sur la branche amont `main`, les workflows **Sync Upstream** existants qui comportent l’étape de fusion automatique de la configuration de déploiement peuvent effectuer la mise à jour en suivant les étapes ci-dessus, sans modifier de YAML ni configurer de PAT. Lancez une nouvelle exécution avec `main` ; les anciennes étiquettes de version ne contiennent pas le correctif. Pour les autres cas, consultez le [dépannage des mises à jour](../DEPLOYMENT.md#升级故障排查) (en chinois).

Cette méthode n’affecte pas les Workers, les liaisons KV ni les Secrets existants. **Si vous avez déjà configuré `ENCRYPTION_KEY`, vous n’avez pas besoin de la saisir à nouveau lors des mises à jour ; si vous ne l’avez pas configurée, vous pouvez tout de même utiliser cette méthode.**

> ⚠️ `ENCRYPTION_KEY` est la clé maîtresse permettant de déchiffrer les données existantes. Veillez à l’enregistrer dans un gestionnaire de mots de passe dès sa création. Les Secrets Cloudflare ne peuvent plus être consultés après enregistrement. Les mises à jour normales ne nécessitent pas de les saisir à nouveau, mais si vous supprimez cette clé sans avoir conservé sa valeur d’origine, les données chiffrées existantes ne pourront pas être récupérées.

> ⚠️ **Retour à une version antérieure à 1.8.0** : depuis la version 1.8.0, les incréments des compteurs HOTP sont stockés séparément des données principales. Avant de revenir en arrière, appelez une fois le point de terminaison de compactage pour réintégrer les compteurs ; sinon, ils reviendront à leurs valeurs au moment de la mise à jour. Consultez la [procédure de retour à une version antérieure](../DEPLOYMENT.md#回滚到-180-之前的版本) (en chinois). Les déploiements utilisant uniquement TOTP ne sont pas concernés.

#### Vérifier le résultat de la fusion

Le workflow `Sync Upstream` est conçu pour toujours effectuer les mises à jour dans **le même dépôt et sur le même Worker**. Il fusionne désormais automatiquement `wrangler.toml` et affiche les différences avec la version amont dans le récapitulatif. Vous pouvez ainsi vérifier quelles valeurs proviennent de votre configuration locale de déploiement :

1. Vérifiez les différences de `wrangler.toml` dans le récapitulatif de l’exécution GitHub Actions.
2. Ouvrez `wrangler.toml` dans votre dépôt.
3. Confirmez que le nom du Worker, les liaisons KV, les routes et les paramètres de déploiement existants sont toujours corrects.
4. Si vous gérez des configurations très spécifiques dans `wrangler.toml`, effectuez des commits supplémentaires si nécessaire.

> Si Cloudflare ne lance pas automatiquement le redéploiement, accédez à la page **Deployments** et redéployez le dernier commit de votre dépôt actuel. Ne supprimez pas l’installation pour la réinstaller.

<a name="guide"></a>

## 📖 Guide d’utilisation

### Ajouter des clés

Cliquez sur le bouton flottant **➕** en bas à droite :

- **Scanner un QR code** — Lire un QR code 2FA avec la caméra et remplir automatiquement les champs.
- **Sélectionner une image** — Importer une capture d’écran contenant un QR code pour une reconnaissance automatique.
- **Coller une capture d’écran** — Utiliser Ctrl+V pour coller une capture de QR code depuis le presse-papiers ; pratique sur un ordinateur sans caméra.
- **Glisser-déposer une image** — Glisser directement une image de QR code dans la boîte de dialogue pour une reconnaissance automatique.
- **Ajout manuel** — Saisir le nom du service et la clé secrète Base32 ; développer les paramètres avancés pour modifier le nombre de chiffres, la période ou l’algorithme.

### Utilisation quotidienne

- **Copier un code** : cliquer directement sur les chiffres du code.
- **Gérer les clés** : cliquer sur **⋯** en haut à droite d’une carte → Afficher le QR code / Copier l’URI / Copier le lien de la page / Modifier / Supprimer.
- **Rechercher** : recherche en temps réel par nom de service ou de compte dans la barre de recherche en haut.
- **Regroupement intelligent** : regrouper automatiquement les services associés et les comptes multiples, avec la possibilité de revenir à une liste simple. L’affichage utilisé après une actualisation peut être fixé dans les Préférences.
- **Trier** : trier par date d’ajout ou par nom.
- **Thème** : bouton d’action flottant → **Paramètres → Préférences → Mode du thème**, puis choisir clair, sombre ou système.

### Importation en masse

Cliquez sur le bouton flottant → **📥 Importation en masse**. Vous pouvez importer un fichier ou coller du texte.

**Formats compatibles :**

| Source                 | Format                                        |
| ---------------------- | --------------------------------------------- |
| Universel              | Texte d’URI `otpauth://` (TXT), CSV, HTML     |
| Google Authenticator   | QR code de migration (`otpauth-migration://`) |
| Aegis                  | Fichier d’exportation JSON                    |
| 2FAS                   | Fichier d’exportation `.2fas`                 |
| Bitwarden              | Exportation JSON ou CSV Authenticator         |
| LastPass Authenticator | Fichier d’exportation JSON                    |
| andOTP                 | Fichier d’exportation JSON                    |
| Ente Auth              | Fichier d’exportation                         |

### Exportation en masse

Cliquez sur le bouton flottant → **📤 Exportation en masse**. Les formats TXT, JSON, CSV et HTML sont pris en charge, ainsi que la génération de **QR codes de migration Google Authenticator**, qui peuvent être scannés pour une importation directe.
Les exportations standard TXT / JSON / CSV / HTML privilégient le format unifié du serveur en ligne et basculent automatiquement vers une exportation locale compatible hors ligne ou lorsque le corps de la requête est trop volumineux.

### Sauvegarde et restauration

Le système effectue des sauvegardes automatiques, déclenchées lors des modifications de données et d’une vérification quotidienne planifiée. Il conserve les 100 dernières sauvegardes ; ce nombre est modifiable dans les paramètres.
Les nouveaux fichiers de sauvegarde suivent **Paramètres → Format d’exportation par défaut**. Les sauvegardes automatiques distantes utilisent la même extension (`txt`, `json`, `csv` ou `html`).

Cliquez sur le bouton flottant → **🔄 Restaurer la configuration** pour consulter la liste des sauvegardes, prévisualiser leur contenu, les restaurer ou les exporter. Vous pouvez également importer un fichier `backup_*.(txt|json|csv|html)` téléchargé depuis WebDAV/S3/OneDrive/Google Drive pour le prévisualiser et le restaurer.

#### Sauvegarde distante

Les sauvegardes peuvent être synchronisées vers un stockage distant. Elles sont envoyées automatiquement lors des modifications de données, et plusieurs destinations de sauvegarde peuvent être configurées :

- **WebDAV** — Prend en charge les services de stockage cloud et les services auto-hébergés utilisant le protocole WebDAV standard. ⚠️ Les services passant par un proxy Cloudflare, tels que Nutstore/jianguoyun, ne sont pas pris en charge, car ils déclenchent des erreurs de boucle 520.
- **Stockage compatible S3** — Prend en charge AWS S3, Cloudflare R2, MinIO, Alibaba Cloud OSS et les autres services compatibles S3.
- **OneDrive** — Après autorisation OAuth Microsoft, les sauvegardes sont écrites dans un sous-dossier du dossier OneDrive propre à l’application.
- **Google Drive** — Après autorisation OAuth Google, les sauvegardes sont écrites dans le dossier Google Drive configuré.

Ajoutez et gérez les destinations de sauvegarde distante dans **Paramètres → Paramètres de synchronisation**.

Les sauvegardes distantes contiennent les mêmes données de sauvegarde que celles générées par l’application. Si `ENCRYPTION_KEY` était configurée lors de la création de la sauvegarde, le fichier distant est lui aussi chiffré. Sa restauration nécessite de conserver la même `ENCRYPTION_KEY` dans le Worker.

Instructions détaillées : [Configurer le stockage cloud](../CLOUD_DRIVE_SETUP.md) (actuellement en chinois).

### Paramètres

Cliquez sur le bouton flottant → **⚙️ Paramètres** :

- **Changer le mot de passe** — Modifier le mot de passe administrateur.
- **Mode du thème** — Choisir clair, sombre ou système.
- **Animation de transition des codes** — Désactiver les animations ou choisir un effet de défilement, de bascule ou de projecteur.
- **Durée de validité de la connexion** — Personnaliser le délai d’expiration du JWT.
- **Format d’exportation par défaut** — Définir le choix d’exportation par défaut et l’extension des nouvelles sauvegardes et des sauvegardes automatiques distantes.
- **Nombre de sauvegardes conservées** — Ajuster le nombre de sauvegardes automatiques à conserver.
- **Sauvegarde distante** — Configurer les destinations WebDAV/S3/OneDrive/Google Drive.
- **Se déconnecter** — Supprimer en un clic le cookie de session actuel et le cache local ; l’opération reste possible localement lorsque le serveur est inaccessible.

### Thèmes

Cliquez sur le bouton flottant → **⚙️ Paramètres → Apparence et thèmes** :

- **Changer de thème** — Choisir le thème officiel par défaut ou un thème de la communauté, le prévisualiser à droite, puis cliquer sur **Appliquer l’apparence** pour l’utiliser.
- **Importer un thème** — Installer l’archive ZIP d’un thème que vous avez créé, ou ajouter votre propre catalogue de thèmes.
- **Créer un thème** — Utiliser v1 pour ne modifier que les couleurs et la disposition (sans JavaScript) ; utiliser v2 pour concevoir entièrement l’interface, à partir du [modèle de thème](https://github.com/wuzf/2fa-theme-template). Voir [Thèmes personnalisés](../THEMES.md) (actuellement en chinois).

Si un thème rend la page inutilisable, ouvrez `https://votre-domaine/?safeMode=1` pour désactiver temporairement les thèmes.

### Installer comme application mobile (PWA)

- **iOS** : ouvrir dans Safari → bouton de partage → Sur l’écran d’accueil.
- **Android** : ouvrir dans Chrome → menu (⋮) → Ajouter à l’écran d’accueil.

Après l’installation, utilisez l’application comme une application native, en plein écran et avec un accès hors ligne.

### Remplissage TOTP dans Chrome / Edge / Firefox

Cliquez sur l’extension pour sélectionner un compte, ou appuyez sur `Ctrl+Shift+U` pour saisir le TOTP actuel d’un compte précédemment associé. Une fois un site Web autorisé, l’extension peut détecter et remplir automatiquement ses champs de vérification. Si plusieurs comptes correspondent, un sélecteur de compte s’affiche. Elle prend en charge un champ unique ou 6/8 champs séparés et ne soumet pas le formulaire.

Après vous être connecté à l’instance 2FA dans le même profil de navigateur et avoir accordé l’accès à l’instance, vous pouvez fermer l’onglet de celle-ci. Par défaut, l’extension lit les clés secrètes via la session valide et calcule les codes en mémoire en arrière-plan pour chaque tâche. Reconnectez-vous lorsque la session expire. L’activation explicite du mode hors ligne enregistre un cache local indépendant de clés secrètes, afin que les codes restent disponibles sans connexion réseau ni onglet d’instance ouvert. Ce cache ne bénéficie pas d’un chiffrement supplémentaire par mot de passe. Le code autorisé de l’extension peut lire l’intégralité de la liste des clés, mais les clés secrètes ne sont jamais envoyées à la fenêtre contextuelle ni au site cible. Les champs situés dans un Shadow DOM ouvert ou dans des iframes de même origine sont pris en charge. HOTP, les iframes d’origine différente, les Shadow DOM fermés et la navigation privée ne sont pas pris en charge.

Consultez le [guide d’installation et d’utilisation](../BROWSER_EXTENSION.md), la [notice de confidentialité Chrome / Edge](../../extension/PRIVACY.md) et la [notice de confidentialité Firefox](../../extension/PRIVACY_FIREFOX.md) (actuellement en chinois).

### 🤖 AI Agent et serveur MCP natif

Créez des jetons Agent (`2fa_at_*`) révocables à moindre privilège dans **Paramètres → Agent / API**. Par défaut, ils sont en lecture seule pour les codes TOTP/Steam et n’exposent jamais les clés Base32 brutes. Cinq options dédiées (`allowHotpAdvance`, `allowAccountWrite`, `allowAccountImportBackup`, `allowSecretRead`, `allowTokenManage`) activent de 3 à 17 outils MCP et les points de terminaison REST associés.

**Claude Code (`~/.claude.json`):**

```json
{
	"mcpServers": {
		"2fa-manager": {
			"type": "http",
			"url": "https://your-2fa.example.com/mcp",
			"headers": { "Authorization": "Bearer YOUR_2FA_AGENT_TOKEN" }
		}
	}
}
```

**Codex (`~/.codex/config.toml`):**

```toml
[mcp_servers.2fa-manager]
url = "https://your-2fa.example.com/mcp"

[mcp_servers.2fa-manager.http_headers]
Authorization = "Bearer YOUR_2FA_AGENT_TOKEN"
```

**Gemini / Antigravity (`~/.gemini/config/mcp_config.json`):**

```json
{
	"mcpServers": {
		"2fa-manager": {
			"serverUrl": "https://your-2fa.example.com/mcp",
			"headers": { "Authorization": "Bearer YOUR_2FA_AGENT_TOKEN" }
		}
	}
}
```

**Grok (`~/.grok/config.toml`):**

```toml
[mcp_servers.2fa-manager]
url = "https://your-2fa.example.com/mcp"
headers = { "Authorization" = "Bearer YOUR_2FA_AGENT_TOKEN" }
```

L’interface web connectée expose également la recherche `/?q=`, les attributs `data-otp-*`, `window.__2FA_AGENT__` en lecture seule et WebMCP ; l’extension prend en charge le **mode Agent Token** (isolé dans IndexedDB) ainsi qu’un build local autonome (`npm run build:extension:agent`). Voir le [guide d’intégration AI Agent](../AGENT_INTEGRATION.md) (chinois simplifié).

## 🔒 Sécurité

[**Stockage et restauration des données**](../../.github/SECURITY.md#storage-en)

- **Mot de passe** : hachage salé PBKDF2-SHA256 (100 000 itérations), JWT stocké dans des cookies HttpOnly + Secure + SameSite=Strict.
- **Chiffrement des données** : lorsque `ENCRYPTION_KEY` est configurée, toutes les clés secrètes, les sauvegardes et les identifiants WebDAV/S3/OneDrive/Google Drive sont chiffrés avec AES-GCM 256 bits. Conservez impérativement la clé d’origine : sans elle, les données chiffrées ne peuvent pas être déchiffrées.
- **Transport** : HTTPS de bout en bout, TLS 1.2+.
- **Confidentialité** : OTP générés côté client, aucune collecte de données d’utilisation, code entièrement ouvert.
- **Durée de validité de la connexion** : 30 jours par défaut, personnalisable dans les paramètres ; renouvellement automatique lors d’une utilisation active lorsqu’il reste moins de 7 jours.

## 🔗 API OTP publique

Générez des codes de vérification directement depuis une URL, sans vous connecter :

```
https://your-worker.workers.dev/otp/YOUR_SECRET_KEY
https://your-worker.workers.dev/otp/YOUR_SECRET_KEY?digits=8&period=60
https://your-worker.workers.dev/otp/YOUR_SECRET_KEY?type=hotp&counter=5
```

Paramètres : `type` (totp/hotp), `digits` (6/8), `period` (30/60/120), `algorithm` (sha1/sha256/sha512), `counter` (pour HOTP)

Les pages TOTP affichent le code actuel et le suivant, tous deux copiables, et s’actualisent sur place à la fin de la période. Les pages HOTP utilisent le compteur indiqué dans le lien ; la copie ne l’incrémente pas.

## 📚 Documentation complémentaire

| Document                                                   | Description                                                                             |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [Guide de déploiement](../DEPLOYMENT.md)                   | Déploiement manuel, configuration KV, Secrets                                           |
| [Configuration du stockage cloud](../CLOUD_DRIVE_SETUP.md) | Configuration de OneDrive / Google Drive (en chinois)                                   |
| [Référence de l’API](../API_REFERENCE.md)                  | Documentation complète des points de terminaison de l’API                               |
| [Guide AI Agent & MCP](../AGENT_INTEGRATION.md)            | Serveur MCP natif, jetons Agent, API REST et mode extension (chinois)                   |
| [Architecture](../ARCHITECTURE.md)                         | Architecture du système et conception technique                                         |
| [Guide de développement](../DEVELOPMENT.md)                | Développement local, tests, style de code                                               |
| [Guide PWA](../PWA_GUIDE.md)                               | Installation de la PWA et fonctionnalités hors ligne                                    |
| [Extension de navigateur](../BROWSER_EXTENSION.md)         | Installation, utilisation et autorisations pour Chrome / Edge / Firefox (en chinois)    |
| [Thèmes personnalisés](../THEMES.md)                       | Installation, changement et création de thèmes (en chinois)                             |
| [SDK des thèmes](../THEME_APP_SDK.md)                      | Interfaces, empaquetage et vérifications pour les thèmes frontend complets (en chinois) |

## 🤝 Contribuer

Vos [Issues](https://github.com/wuzf/2fa/issues) et [Pull Requests](https://github.com/wuzf/2fa/pulls) sont les bienvenues. Pour les détails de développement, consultez le [guide de développement](../DEVELOPMENT.md).

## 📄 Licence

[Licence MIT](../../LICENSE)

## 🌟 Historique des étoiles

<p align="center">
  <a href="https://github.com/wuzf/2fa/tree/star-history">
    <img alt="Graphique de l’évolution des étoiles GitHub" src="https://raw.githubusercontent.com/wuzf/2fa/refs/heads/star-history/star-history.svg" />
  </a>
</p>

---

<div align="center">

**Si 2FA vous est utile, donnez une étoile au projet sur [GitHub](https://github.com/wuzf/2fa).**

Créé avec ❤️ par [wuzf](https://github.com/wuzf)

</div>
