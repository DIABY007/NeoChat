/**
 * Convertit le formatage Markdown standard (généré par les LLMs) en formatage natif WhatsApp
 * afin d'éviter les astérisques supplémentaires (**texte**, ***texte***, * puces, ### titres).
 */
export function formatWhatsAppMessage(text: string): string {
  if (!text) return text;

  const preserved: string[] = [];
  const hold = (segment: string): string => {
    const token = `\uE000KEEP_${preserved.length}\uE001`;
    preserved.push(segment);
    return token;
  };

  // Protéger les blocs/extraits de code et URLs pour ne pas altérer leurs caractères (*, _, ~)
  let result = text
    .replace(/```[\s\S]*?```/g, (match) => hold(match))
    .replace(/`[^`\n]+`/g, (match) => hold(match))
    .replace(/https?:\/\/[^\s<>()]+/g, (match) => hold(match));

  // Déséchapper les caractères Markdown échappés (\*, \_, etc.)
  result = result.replace(/\\([*_~`#])/g, '$1');

  // Séparateurs horizontaux *** ou **** seuls sur une ligne
  result = result.replace(/^[ \t]*\*{3,}[ \t]*$/gm, '---');

  // Puces Markdown "* item" -> "• item" (évite un astérisque parasite en début de ligne)
  result = result.replace(/^([ \t]*)\*[ \t]+/gm, '$1• ');

  // Titres Markdown "# Titre" / "### **Titre**" -> "*Titre*"
  result = result.replace(/^[ \t]*#{1,6}[ \t]+(.+?)[ \t]*$/gm, (_, heading: string) => {
    const cleanHeading = heading
      .replace(/[ \t]+#*$/, '')
      .replace(/^\*+|\*+$/g, '')
      .trim();
    return cleanHeading ? `*${cleanHeading}*` : '';
  });

  // Liens Markdown [libellé](https://...) -> libellé (https://...)
  result = result.replace(
    /\[([^\]\n]+)\]\((\uE000KEEP_\d+\uE001)\)/g,
    (_, label: string, urlToken: string) => {
      const cleanLabel = label.trim();
      return cleanLabel ? `${cleanLabel} (${urlToken})` : urlToken;
    }
  );

  // Barré Markdown ~~texte~~ -> WhatsApp ~texte~
  result = result.replace(/~~([^\n~]+?)~~/g, (_, inner: string) => {
    const core = inner.trim();
    return core ? `~${core}~` : '';
  });

  // Gras Markdown **texte** / ***texte*** -> WhatsApp *texte* (sans espace interne ni astérisque en trop)
  result = result.replace(/\*{2,}([^\n]+?)\*{2,}/g, (_, inner: string) => {
    const core = inner.trim().replace(/^\*+|\*+$/g, '').trim();
    return core ? `*${core}*` : '';
  });

  // Gras Markdown __texte__ -> WhatsApp *texte*
  result = result.replace(/__([^\n_]+?)__/g, (_, inner: string) => {
    const core = inner.trim().replace(/^_+|_+$/g, '').trim();
    return core ? `*${core}*` : '';
  });

  // Filet de sécurité : supprimer tout double/triple astérisque résiduel (asymétrique ou tronqué)
  result = result.replace(/\*{2,}/g, '*');

  // Restaurer les blocs de code et URLs intacts
  result = result.replace(/\uE000KEEP_(\d+)\uE001/g, (_, idx) => preserved[Number(idx)] ?? '');

  return result;
}
