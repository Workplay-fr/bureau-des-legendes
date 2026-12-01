// Reçoit le formulaire « Brokers et apporteurs d'affaires » et l'enregistre dans le CRM Nexudus :
// le broker devient un contact (retrouvé ou créé, avec son cabinet), et une opportunité est créée dans le tableau
// « Brokers · Apporteurs d'affaires », colonne « Nouvelle demande broker », avec le broker en apporteur (Agent).
// Le client final est souvent confidentiel : son nom est facultatif et figure dans le titre de la carte s'il est donné.
import { CFG, nx, contact, nettoie, emailValide, json, tropDEnvois, vide, isoZ, bilingue, emailRefuse } from "../lib/nexudus.mjs";

const COLONNE = Number(process.env.NEXUDUS_BROKER_COLUMN_ID || 1415388350); // Brokers · Apporteurs d'affaires · Nouvelle demande broker
const RESPONSABLE = 1417540719; // Matthias Cohen-Hadria (administrateur Flow)

export const CABINETS = [
  "CBRE", "JLL", "Cushman & Wakefield", "BNP Paribas Real Estate", "Knight Frank", "Savills", "Colliers", "Arthur Loyd", "Evolis",
  "Flashoffice", "Instant Offices (The Instant Group)", "Workthere", "Bureaux à Partager", "Hubble",
];
// Taille d'équipe → valeur mensuelle HT estimée (ordre de grandeur pour le tableau, à affiner après qualification).
const EQUIPES = { "1 à 5 postes": 2000, "6 à 10 postes": 4500, "11 à 20 postes": 8500, "21 à 50 postes": 18000, "Plus de 50 postes": 30000, "À préciser": null };
const DELAIS = ["Dès que possible", "Sous 3 mois", "3 à 6 mois", "Au-delà de 6 mois", "As soon as possible", "Within 3 months", "3 to 6 months", "Beyond 6 months"];

const traiter = async (req) => {
  if (req.method !== "POST") return json(405, { ok: false, erreur: "Méthode non autorisée." });
  if (vide()) return json(500, { ok: false, erreur: "Le site n'est pas encore relié à Nexudus." });
  let d; try { d = await req.json(); } catch { return json(400, { ok: false, erreur: "Demande illisible." }); }

  if (d.site_web) return json(200, { ok: true });
  if (!d.ouvert_le || Date.now() - Number(d.ouvert_le) < 3000) return json(429, { ok: false, erreur: "Merci de patienter quelques secondes avant d'envoyer." });
  if (tropDEnvois(req)) return json(429, { ok: false, erreur: "Trop de demandes envoyées. Réessayez dans quelques minutes." });

  const autre = nettoie(d.cabinet_autre, 120);
  const v = {
    cabinet: CABINETS.includes(d.cabinet) ? d.cabinet : autre,
    nom: nettoie(d.nom, 120), email: nettoie(d.email, 160).toLowerCase(), tel: nettoie(d.tel, 40),
    client: nettoie(d.client, 120),
    equipe: Object.hasOwn(EQUIPES, d.equipe) ? d.equipe : "À préciser",
    // Espaces cochés par le broker : cartes lues en direct sur le plan d'étage (noms libres, nettoyés).
    espaces: (Array.isArray(d.espaces) ? d.espaces : []).slice(0, 8).map(e => nettoie(e, 80)).filter(Boolean),
    delai: DELAIS.includes(d.delai) ? d.delai : "",
    budget: nettoie(d.budget, 80), besoins: nettoie(d.besoins, 2000),
  };
  if (v.cabinet.length < 2) return json(400, { ok: false, erreur: "Indiquez le nom de votre cabinet." });
  if (v.nom.length < 2) return json(400, { ok: false, erreur: "Indiquez votre nom." });
  if (!emailValide(v.email)) return json(400, { ok: false, erreur: "Cette adresse e-mail n'est pas valide." });
  if (!d.accord) return json(400, { ok: false, erreur: "Merci d'accepter d'être recontacté." });

  try {
    const b = await contact({ nom: v.nom, email: v.email, tel: v.tel, societe: v.cabinet, note: `Broker / apporteur d'affaires (${v.cabinet}). Contact créé depuis le site vitrine.` });
    const clientTxt = v.client || "Client confidentiel";
    const notes = [
      `Apporteur : ${v.nom} · ${v.cabinet} · ${v.email}${v.tel ? " · " + v.tel : ""}`,
      `Client : ${clientTxt}`,
      `Équipe : ${v.equipe}`,
      v.espaces.length && `Espace recherché : ${v.espaces.join(", ")}`,
      v.delai && `Emménagement : ${v.delai}`,
      v.budget && `Budget indiqué : ${v.budget}`,
      v.besoins && `Besoins : ${v.besoins}`,
      EQUIPES[v.equipe] && `Valeur mensuelle estimée d'après la taille d'équipe : ${EQUIPES[v.equipe]} € HT`,
    ].filter(Boolean).join("\n");
    const demain = new Date(Date.now() + 864e5);
    await nx("POST", "/crm/crmopportunities", {
      Name: `${v.cabinet} · ${clientTxt} · ${v.equipe}`.slice(0, 120), CrmBoardColumnId: COLONNE, CoworkerId: b.id, AgentId: b.id,
      Status: 1, Position: 0, LeadSource: 11, ResponsibleId: RESPONSABLE, DueDate: isoZ(demain), Value: EQUIPES[v.equipe], Notes: notes,
      UtmSource: nettoie(d.utm_source, 80) || "site-vitrine", UtmMedium: nettoie(d.utm_medium, 80) || "formulaire-broker", UtmCampaign: nettoie(d.utm_campaign, 80) || null,
    });
    await nx("POST", "/spaces/coworkertasks", { BusinessId: CFG.business, CoworkerId: b.id, Name: `Broker · rappeler ${v.nom} (${v.cabinet}) pour qualifier la demande ${clientTxt}`.slice(0, 200),
      DueDate: isoZ(demain), ResponsibleId: RESPONSABLE, NotifyByEmail: true, DisplayToEveryone: true, Completed: false, Notes: notes })
      .catch(e => console.error("Tâche non créée :", e.message));
    return json(200, { ok: true, nouveau: b.nouveau });
  } catch (e) {
    console.error(e.message, JSON.stringify(e.details || null));
    return emailRefuse(e) || json(502, { ok: false, erreur: "Votre demande n'a pas pu être enregistrée. Réessayez ou appelez-nous au +33 1 84 80 12 34." });
  }
};

export default bilingue(traiter);

export const config = { path: "/api/broker" };
