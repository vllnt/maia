/**
 * French words that English never uses, so English text never trips them
 * (English keeps "pour", "comment", "attention" and "Bonjour", the mDNS
 * service). This module imports nothing, so a CI job that installs no
 * dependencies can check a commit message with it.
 */
const frenchOnlyWords = new Set([
  "alors",
  "aussi",
  "avec",
  "c'est",
  "cette",
  "dans",
  "déjà",
  "donc",
  "dossier",
  "également",
  "ensuite",
  "erreur",
  "être",
  "fichier",
  "lorsque",
  "mais",
  "maintenant",
  "merci",
  "noeud",
  "notamment",
  "nous",
  "nœud",
  "parce",
  "pourquoi",
  "projet",
  "requête",
  "réponse",
  "sont",
  "toujours",
  "très",
  "tâche",
  "utilisateur",
  "voici",
  "vous",
  "étape",
]);
const textWordPattern = /[\p{L}'’]+/gu;

/**
 * Words of a text that English never uses, sorted; empty for English text.
 * @param {string} content
 */
export const findFrenchWords = (content) =>
  [
    ...new Set(
      (content.match(textWordPattern) ?? [])
        .map((word) => word.toLowerCase().replaceAll("’", "'"))
        .filter((word) => frenchOnlyWords.has(word)),
    ),
  ].sort();
