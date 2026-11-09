# Depuis un ordinateur : nucleo

**nucleo** est une ligne de commande pour votre ordinateur (Windows, macOS, Linux) qui travaille sur les fichiers de l'appareil par le réseau : lister, copier dans les deux sens, garder un dossier synchronisé, déplacer, supprimer vers la Corbeille, chercher, suivre les changements. Elle permet aussi à un assistant IA sur l'ordinateur de travailler sur les fichiers de l'appareil, dans les limites que vous fixez.

## Ce qu'il faut

- Node.js 20.10 ou plus récent sur l'ordinateur, puis le paquet nucleo : `npm install -g nucleoos-cli-<version>.tgz`.
- L'ordinateur et l'appareil sur le même réseau.

## Se connecter une fois

- `nucleo discover` liste les appareils trouvés sur le réseau (`--scan` cherche plus loin).
- `nucleo connect <adresse>` associe l'ordinateur avec le même code PIN à 6 chiffres que demande un nouveau navigateur. Sur un appareil avec des comptes, il demande à la place votre nom et votre mot de passe. L'appareil est mémorisé : les commandes suivantes n'ont plus besoin de l'adresse.
- `nucleo doctor` vérifie tout : la connexion, l'accès, l'espace, un fichier d'essai écrit puis relu, la vitesse.
- Utilisez-le sur un réseau de confiance : en `http://`, le code PIN, le mot de passe et les fichiers circulent en clair, comme avec le navigateur. `nucleo logout` ferme la session sur cet ordinateur.

## Commandes de tous les jours

- `nucleo ls Pictures` liste un dossier ; les chemins qui ne commencent pas par `/` partent de vos fichiers (`/data`).
- `nucleo put rapport.pdf Documents/` copie vers l'appareil, `nucleo get Documents/rapport.pdf` copie vers l'ordinateur ; `-r` pour des dossiers entiers. Un téléchargement interrompu reprend là où il s'était arrêté.
- `nucleo sync ./music :Music` rend le dossier de l'appareil identique à celui de l'ordinateur (dans l'autre sens aussi). Avec `--delete`, ce qui n'est plus dans la source est mis de côté dans un dossier `.nucleo-removed-…`, jamais effacé.
- `nucleo rm Pictures/ancienne.jpg` l'envoie à la Corbeille ; `nucleo trash ls` et `nucleo trash restore 1` la ramènent.
- `nucleo find '*.jpg'`, `nucleo du`, `nucleo df`, `nucleo watch Documents`.
- `nucleo help` liste toutes les commandes, `nucleo help <commande>` ses options et des exemples.

Un fichier déjà présent n'est jamais remplacé sans demander. La Corbeille garde 20 éléments : quand une suppression ferait sortir définitivement le plus ancien, nucleo demande d'abord. Les fichiers du système (hors de `/data`) ne sont pas touchés, sauf si vous ajoutez `--system`.

## Assistants IA

`nucleo mcp` met les fichiers de l'appareil à disposition d'un assistant IA compatible avec le Model Context Protocol (par exemple `claude mcp add nucleo -- nucleo mcp`). Par défaut, l'assistant :

- travaille seulement dans vos fichiers (`/data`), ou dans le dossier indiqué avec `--root` ;
- ne peut rien perdre définitivement : ce qu'il supprime ou remplace va dans la Corbeille, et quand elle est pleine, c'est refusé ;
- ne voit jamais le code PIN ni un mot de passe, et ne peut pas toucher aux fichiers de l'ordinateur, sauf si vous lui indiquez un dossier avec `--local-root`.

`--read-only` ne lui laisse que la lecture et la recherche.
