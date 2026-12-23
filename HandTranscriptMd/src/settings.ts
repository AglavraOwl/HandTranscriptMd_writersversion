/* =============================================
   Settings — Configurazione del plugin
   ============================================= */

import { App, PluginSettingTab, Setting, Notice } from 'obsidian';
import type HandwritingPlugin from './main';
import { t, setLocale, availableLocales, localeNames } from './i18n';
import { DEFAULT_LINE_SPACING, MIN_LINE_SPACING, MAX_LINE_SPACING, clampLineSpacing } from './drawing-canvas';
import { fetchOpenRouterModels, testGeminiConnection, testOpenRouterConnection, OpenRouterModelSuggestModal } from './openrouter';

// Modalità sfondo: chiaro, scuro o automatico (segue il tema di Obsidian)
export type BgMode = 'light' | 'dark' | 'auto';

// Provider OCR: quale servizio usare per il riconoscimento
export type OcrProvider = 'gemini' | 'openrouter';

// Quanto "ragiona" il modello OpenRouter ('default' = non inviare nulla, decide il modello)
export type ReasoningEffort = 'default' | 'low' | 'medium' | 'high';

// Sotto questa soglia la trascrizione verrebbe quasi sempre troncata
const MIN_MAX_TOKENS = 500;

export interface HandwritingSettings {
	svgFolder: string;            // cartella dove salvare i file SVG
	organizeByNote: boolean;      // se true, rispecchia il percorso della nota come sottocartella sotto svgFolder
	canvasWidth: number;          // larghezza interna del canvas (px)
	canvasHeight: number;         // altezza interna del canvas (px)
	lineSpacing: number;          // distanza tra le righe del foglio (px); si applica ai nuovi blocchi
	bgMode: BgMode;               // modalità sfondo
	ocrLanguages: string[];       // lingue per il riconoscimento OCR (codici BCP-47, es. 'it', 'en')
	ocrProvider: OcrProvider;     // provider OCR attivo ('gemini' o 'openrouter')
	geminiApiKey: string;         // chiave API Google Gemini per l'OCR
	openrouterApiKey: string;     // chiave API OpenRouter per l'OCR
	openrouterModel: string;      // id del modello OpenRouter selezionato (es. 'google/gemini-2.5-flash')
	openrouterMaxTokens: number;  // lunghezza massima della risposta (max_tokens), ragionamento incluso
	openrouterReasoningEffort: ReasoningEffort;
	useCustomWordlist: boolean;   // usa handwriting-words.md (cascading dalla nota alla radice) come suggerimento OCR
	removeHyphenBreaks: boolean;  // unisce le parole spezzate a fine riga ("дотро- нулась" → "дотронулась")
	stayOnCurrentNote: boolean;   // a conversione finita non porta il focus sulla nota convertita: mostra solo una notifica
	debugMode: boolean;           // mostra Notice di debug per eventi IME/touch
	uiLanguage: string;           // lingua dell'interfaccia impostazioni ('auto' = segue sistema)
	continuousMode: boolean;      // unisce tutte le righe in un unico paragrafo, //Z per andare a capo
	autoScrollOnExpand: boolean;  // scorrimento automatico quando l'area di scrittura si espande
}

// Colori predefiniti per le modalità light e dark
export const BG_COLORS: Record<'light' | 'dark', string> = {
	light: '#ffffff',
	dark: '#1e1e1e',
};

// Colore righe adattato allo sfondo
export const LINE_COLORS: Record<'light' | 'dark', string> = {
	light: '#e0e0e0',
	dark: '#3a3a3a',
};

// Risolve 'auto' al tema effettivo leggendo la classe Obsidian sul body
function resolveAutoMode(): 'light' | 'dark' {
	return activeDocument.body.classList.contains('theme-dark') ? 'dark' : 'light';
}

// Ritorna il colore sfondo effettivo in base alle impostazioni
export function getEffectiveBgColor(settings: HandwritingSettings): string {
	const mode = settings.bgMode === 'auto' ? resolveAutoMode() : settings.bgMode;
	return BG_COLORS[mode];
}

// Ritorna il colore righe effettivo in base alle impostazioni
export function getEffectiveLineColor(settings: HandwritingSettings): string {
	const mode = settings.bgMode === 'auto' ? resolveAutoMode() : settings.bgMode;
	return LINE_COLORS[mode];
}

// Mappa colori chiari ↔ scuri per adattare i tratti al cambio tema.
// Quando l'utente cambia tema, i tratti con colori della palette opposta
// vengono rimappati ai corrispondenti colori leggibili.
// Esportati per essere usati da editor-view.ts senza ridefinirli.
export const LIGHT_COLORS = ['#000000', '#1e40af', '#dc2626', '#16a34a'];
export const DARK_COLORS  = ['#ffffff', '#60a5fa', '#f87171', '#4ade80'];

// Risolve se il tema è scuro tenendo conto di 'auto' (legge la classe Obsidian sul body)
export function resolveIsDark(bgMode: string): boolean {
	if (bgMode === 'auto') return activeDocument.body.classList.contains('theme-dark');
	return bgMode === 'dark';
}

// Rimappa il colore di un tratto in base al tema corrente
export function remapStrokeColor(color: string, bgMode: BgMode): string {
	// 'auto' viene risolto al tema Obsidian attuale al momento della chiamata
	const mode = bgMode === 'auto' ? resolveAutoMode() : bgMode;
	const c = color.toLowerCase();
	if (mode === 'dark') {
		// Se il tratto ha un colore "chiaro" (della palette light), mappalo al corrispondente dark
		const idx = LIGHT_COLORS.indexOf(c);
		if (idx >= 0) return DARK_COLORS[idx]!;
	} else {
		// Viceversa: colori dark → light
		const idx = DARK_COLORS.indexOf(c);
		if (idx >= 0) return LIGHT_COLORS[idx]!;
	}
	// Colori non in palette: lascia invariato
	return color;
}

export const DEFAULT_SETTINGS: HandwritingSettings = {
	svgFolder: '_handwriting',
	organizeByNote: false,        // default: comportamento attuale (cartella piatta)
	canvasWidth: 800,
	canvasHeight: 300,
	lineSpacing: DEFAULT_LINE_SPACING,
	bgMode: 'auto',              // default: segue automaticamente il tema di Obsidian
	ocrLanguages: ['it', 'en'],   // italiano e inglese di default
	ocrProvider: 'gemini',        // default: comportamento attuale
	geminiApiKey: '',
	openrouterApiKey: '',
	openrouterModel: '',
	openrouterMaxTokens: 8000,    // limita il costo che OpenRouter riserva prima della richiesta
	openrouterReasoningEffort: 'low',
	useCustomWordlist: true,
	removeHyphenBreaks: false,    // default: testo OCR invariato
	stayOnCurrentNote: false,     // default: comportamento attuale (focus sulla nota convertita)
	debugMode: false,
	uiLanguage: 'auto',           // default: segue la lingua di sistema di Obsidian
	continuousMode: false,
	autoScrollOnExpand: true,     // default: comportamento attuale (scorre sempre)
};

export class HandwritingSettingTab extends PluginSettingTab {
	plugin: HandwritingPlugin;

	constructor(app: App, plugin: HandwritingPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		// Classe per scopare i CSS responsive delle impostazioni
		containerEl.addClass('hwm_settings');

		new Setting(containerEl).setName('Handwriting to Markdown').setHeading();

		// Riga versione
		containerEl.createEl('p', {
			text: `v${this.plugin.manifest.version}`,
			cls: 'setting-item-description',
		});

		// --- Lingua interfaccia ---
		new Setting(containerEl)
			.setName(t('ui_language_name'))
			.setDesc(t('ui_language_desc'))
			.addDropdown(drop => {
				// Prima voce: automatico
				drop.addOption('auto', t('ui_language_auto'));
				// Una voce per ogni lingua disponibile nel plugin, con nome nativo
				availableLocales().forEach(code => { drop.addOption(code, localeNames[code] ?? code); });
				drop.setValue(this.plugin.settings.uiLanguage);
				drop.onChange((value) => { void (async () => {
					this.plugin.settings.uiLanguage = value;
					await this.plugin.saveSettings();
					// Aggiorna il dizionario attivo e ridisegna la pagina impostazioni
					setLocale(value);
					this.display();
				})(); });
			});

		// --- Cartella SVG ---
		new Setting(containerEl)
			.setName(t('svg_folder_name'))
			.setDesc(t('svg_folder_desc'))
			.addText(text => text
				.setPlaceholder('_handwriting')
				.setValue(this.plugin.settings.svgFolder)
				.onChange(async (value) => {
					this.plugin.settings.svgFolder = value || '_handwriting';
					await this.plugin.saveSettings();
				}));

		// --- Organizza per nota ---
		new Setting(containerEl)
			.setName(t('organize_by_note_name'))
			.setDesc(t('organize_by_note_desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.organizeByNote)
				.onChange(async (value) => {
					this.plugin.settings.organizeByNote = value;
					await this.plugin.saveSettings();
				}));

		// --- Larghezza canvas ---
		new Setting(containerEl)
			.setName(t('canvas_width_name'))
			.setDesc(t('canvas_width_desc'))
			.addText(text => text
				.setValue(String(this.plugin.settings.canvasWidth))
				.onChange(async (value) => {
					const n = parseInt(value);
					if (!isNaN(n) && n > 100) {
						this.plugin.settings.canvasWidth = n;
						await this.plugin.saveSettings();
					}
				}));

		// --- Altezza canvas ---
		new Setting(containerEl)
			.setName(t('canvas_height_name'))
			.setDesc(t('canvas_height_desc'))
			.addText(text => text
				.setValue(String(this.plugin.settings.canvasHeight))
				.onChange(async (value) => {
					const n = parseInt(value);
					if (!isNaN(n) && n > 50) {
						this.plugin.settings.canvasHeight = n;
						await this.plugin.saveSettings();
					}
				}));

		// --- Spaziatura righe ---
		new Setting(containerEl)
			.setName(t('line_spacing_name'))
			.setDesc(t('line_spacing_desc'))
			.addSlider(slider => slider
				.setLimits(MIN_LINE_SPACING, MAX_LINE_SPACING, 2)
				.setValue(clampLineSpacing(this.plugin.settings.lineSpacing))
				.setDynamicTooltip()
				.onChange(async (value) => {
					this.plugin.settings.lineSpacing = value;
					await this.plugin.saveSettings();
				}))
			.addExtraButton(btn => btn
				.setIcon('reset')
				.setTooltip(t('line_spacing_reset'))
				.onClick(async () => {
					this.plugin.settings.lineSpacing = DEFAULT_LINE_SPACING;
					await this.plugin.saveSettings();
					this.display();
				}));

		// --- Sfondo canvas ---
		new Setting(containerEl)
			.setName(t('bg_mode_name'))
			.setDesc(t('bg_mode_desc'))
			.addDropdown(drop => drop
				.addOption('auto', t('bg_mode_auto'))
				.addOption('light', t('bg_mode_light'))
				.addOption('dark', t('bg_mode_dark'))
				.setValue(this.plugin.settings.bgMode)
				.onChange(async (value) => {
					this.plugin.settings.bgMode = value as BgMode;
					await this.plugin.saveSettings();
					// Notifica pannelli (dark class) e SVG attivi (remap colori)
					this.plugin.notifyBgModeChange();
				}));

		// --- Scorrimento automatico ---
		new Setting(containerEl)
			.setName(t('auto_scroll_name'))
			.setDesc(t('auto_scroll_desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.autoScrollOnExpand)
				.onChange(async (value) => {
					this.plugin.settings.autoScrollOnExpand = value;
					await this.plugin.saveSettings();
				}));

		// --- Provider OCR ---
		new Setting(containerEl)
			.setName(t('ocr_provider_name'))
			.setDesc(t('ocr_provider_desc'))
			.addDropdown(drop => drop
				.addOption('gemini', t('ocr_provider_gemini'))
				.addOption('openrouter', t('ocr_provider_openrouter'))
				.setValue(this.plugin.settings.ocrProvider)
				.onChange(async (value) => {
					this.plugin.settings.ocrProvider = value as OcrProvider;
					await this.plugin.saveSettings();
				}));

		// --- Chiave API Gemini (+ test connessione) ---
		new Setting(containerEl)
			.setName(t('gemini_key_name'))
			.setDesc(t('gemini_key_desc'))
			.addText(text => {
				text
					.setPlaceholder(t('gemini_key_placeholder'))
					.setValue(this.plugin.settings.geminiApiKey)
					.onChange(async (value) => {
						this.plugin.settings.geminiApiKey = value.trim();
						await this.plugin.saveSettings();
					});
				// Maschera il testo come password per nascondere la chiave
				text.inputEl.type = 'password';
			})
			.addButton(btn => btn
				.setButtonText(t('btn_test_connection'))
				.onClick(() => { void (async () => {
					btn.setDisabled(true);
					btn.setButtonText(t('notice_testing_connection'));
					const result = await testGeminiConnection(this.plugin.settings.geminiApiKey);
					new Notice(result.ok ? t('notice_connection_ok') : t('notice_connection_fail') + result.message);
					btn.setButtonText(t('btn_test_connection'));
					btn.setDisabled(false);
				})(); }));

		// --- Chiave API OpenRouter (+ test connessione) ---
		new Setting(containerEl)
			.setName(t('openrouter_key_name'))
			.setDesc(t('openrouter_key_desc'))
			.addText(text => {
				text
					.setPlaceholder(t('openrouter_key_placeholder'))
					.setValue(this.plugin.settings.openrouterApiKey)
					.onChange(async (value) => {
						this.plugin.settings.openrouterApiKey = value.trim();
						await this.plugin.saveSettings();
					});
				// Maschera il testo come password per nascondere la chiave
				text.inputEl.type = 'password';
			})
			.addButton(btn => btn
				.setButtonText(t('btn_test_connection'))
				.onClick(() => { void (async () => {
					btn.setDisabled(true);
					btn.setButtonText(t('notice_testing_connection'));
					const result = await testOpenRouterConnection(this.plugin.settings.openrouterApiKey);
					new Notice(result.ok ? t('notice_connection_ok') : t('notice_connection_fail') + result.message);
					btn.setButtonText(t('btn_test_connection'));
					btn.setDisabled(false);
				})(); }));

		// --- Modello OpenRouter ---
		new Setting(containerEl)
			.setName(t('openrouter_model_name'))
			.setDesc(t('openrouter_model_desc'))
			.addButton(btn => btn
				.setButtonText(this.plugin.settings.openrouterModel || t('model_none_selected'))
				.onClick(() => { void (async () => {
					btn.setDisabled(true);
					new Notice(t('notice_fetching_models'));
					try {
						const models = await fetchOpenRouterModels();
						new OpenRouterModelSuggestModal(this.app, models, (model) => { void (async () => {
							this.plugin.settings.openrouterModel = model.id;
							await this.plugin.saveSettings();
							this.display();
						})(); }).open();
					} catch (e: unknown) {
						new Notice(t('notice_connection_fail') + (e instanceof Error ? e.message : String(e)));
					} finally {
						btn.setDisabled(false);
					}
				})(); }));

		// --- Lunghezza massima risposta (OpenRouter) ---
		new Setting(containerEl)
			.setName(t('openrouter_max_tokens_name'))
			.setDesc(t('openrouter_max_tokens_desc'))
			.addText(text => text
				.setValue(String(this.plugin.settings.openrouterMaxTokens))
				.onChange(async (value) => {
					const n = Number(value);
					if (Number.isInteger(n) && n >= MIN_MAX_TOKENS) {
						this.plugin.settings.openrouterMaxTokens = n;
						await this.plugin.saveSettings();
					}
				}));

		// --- Impegno di ragionamento (OpenRouter) ---
		new Setting(containerEl)
			.setName(t('openrouter_effort_name'))
			.setDesc(t('openrouter_effort_desc'))
			.addDropdown(drop => drop
				.addOption('default', t('openrouter_effort_default'))
				.addOption('low', t('openrouter_effort_low'))
				.addOption('medium', t('openrouter_effort_medium'))
				.addOption('high', t('openrouter_effort_high'))
				.setValue(this.plugin.settings.openrouterReasoningEffort)
				.onChange(async (value) => {
					this.plugin.settings.openrouterReasoningEffort = value as ReasoningEffort;
					await this.plugin.saveSettings();
				}));

		// --- Lingue OCR ---
		new Setting(containerEl)
			.setName(t('ocr_langs_name'))
			.setDesc(t('ocr_langs_desc'))
			.addText(text => text
				// Mostra l'array come stringa "it, en"
				.setValue(this.plugin.settings.ocrLanguages.join(', '))
				.setPlaceholder(t('ocr_langs_placeholder'))
				.onChange(async (value) => {
					// Parsa la stringa in array, rimuovendo spazi e voci vuote
					const langs = value
						.split(',')
						.map(l => l.trim())
						.filter(l => l.length > 0);
					this.plugin.settings.ocrLanguages = langs.length > 0 ? langs : ['it', 'en'];
					await this.plugin.saveSettings();
				}));

		// --- Wordlist personalizzata ---
		new Setting(containerEl)
			.setName(t('wordlist_name'))
			.setDesc(t('wordlist_desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.useCustomWordlist)
				.onChange(async (value) => {
					this.plugin.settings.useCustomWordlist = value;
					await this.plugin.saveSettings();
				}));

		// --- Trattini di a capo ---
		new Setting(containerEl)
			.setName(t('hyphen_breaks_name'))
			.setDesc(t('hyphen_breaks_desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.removeHyphenBreaks)
				.onChange(async (value) => {
					this.plugin.settings.removeHyphenBreaks = value;
					await this.plugin.saveSettings();
				}));

		// --- Resta sulla nota corrente a conversione finita ---
		new Setting(containerEl)
			.setName(t('stay_on_note_name'))
			.setDesc(t('stay_on_note_desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.stayOnCurrentNote)
				.onChange(async (value) => {
					this.plugin.settings.stayOnCurrentNote = value;
					await this.plugin.saveSettings();
				}));

		// --- Modalità debug (nascosta dall'UI, funzionalità mantenuta) ---

		// --- Riferimento keyword OCR (sezione espandibile) ---
		// NOTA SVILUPPATORI: se aggiungi una keyword in md-parser.ts, aggiornala anche qui!
		const details = containerEl.createEl('details', { cls: 'hwm_keyword-ref' });
		details.createEl('summary', {
			text: t('keywords_summary'),
			cls: 'hwm_keyword-summary',
		});
		details.createEl('p', {
			text: t('keywords_desc'),
			cls: 'setting-item-description',
		});

		// Tabella keyword: [nome, sintassi, output]
		// Le parole segnaposto (titolo, testo, ecc.) vengono tradotte via t()
		const T = t('kw_title');   // es. "Titolo" / "Title"
		const X = t('kw_text');    // es. "testo"  / "text"
		const FN = t('kw_footnote'); // es. "nota a piè pagina" / "footnote"
		const W = t('kw_word');    // es. "parola" / "word"
		const KEYWORDS: [string, string, string][] = [
			['//H1',              `//H1 ${T}`,                `# ${T}`],
			['//H2',              `//H2 ${T}`,                `## ${T}`],
			['//H3',              `//H3 ${T}`,                `### ${T}`],
			['//H4',              `//H4 ${T}`,                `#### ${T}`],
			['//B / //BOLD',      `//B ${X}`,                 `**${X}**`],
			['//I',               `//I ${X}`,                 `*${X}*`],
			['//BI',              `//BI ${X}`,                `***${X}***`],
			['//S / //STRIKE',    `//S ${X}`,                 `~~${X}~~`],
			['//HL',              `//HL ${X}`,                `==${X}==`],
			['//COM',             `//COM ${X} //COM`,        `%%${X}%%`],
			['//CODE',            `//CODE ${X}`,              `\`${X}\``],
			['//CODEBLOCK',       '//CODEBLOCK js',           '```js\n...\n```'],
			['//LIST',            '//LIST a, b, c',           '- a\n- b\n- c'],
			['//NUMLIST',         '//NUMLIST a, b, c',        '1. a\n2. b\n3. c'],
			['//CHECK',           '//CHECK a, b, c',          '- [ ] a\n- [ ] b\n- [ ] c'],
			['//TABLE',           '//TABLE Col1, Col2',       '| Col1 | Col2 |\n|---|---|\n| ... |'],
			['//NOTE',            `//NOTE ${X}`,              `> [!NOTE]\n> ${X}`],
			['//WARN',            `//WARN ${X}`,              `> [!WARNING]\n> ${X}`],
			['//TIP',             `//TIP ${X}`,               `> [!TIP]\n> ${X}`],
			['//INFO',            `//INFO ${X}`,              `> [!INFO]\n> ${X}`],
			['//ERROR',           `//ERROR ${X}`,             `> [!ERROR]\n> ${X}`],
			['//IMPORTANT',       `//IMPORTANT ${X}`,         `> [!IMPORTANT]\n> ${X}`],
			['//QUOTE',           `//QUOTE ${X}`,             `> ${X}`],
			['//LINK',            `//LINK ${X}, url`,         `[${X}](url)`],
			['//IMG',             '//IMG alt, url',           '![alt](url)'],
			['//HR / //SEP',      '//HR',                     '---'],
			['//FN',              `//FN ${FN}`,               `[^1]: ${FN}`],
			['//MATH',            '//MATH formula',           '$formula$'],
			['//MATHBLOCK',       '//MATHBLOCK',              '$$\n...\n$$'],
			['//TAG',             `//TAG ${W}`,               `#${W}`],
			['//DATE',            '//DATE',                   'YYYY-MM-DD'],
			['//TIME',            '//TIME',                   'HH:mm'],
			['//DATETIME',        '//DATETIME',               'YYYY-MM-DD HH:mm'],
			['//INDENT',          `//INDENT ${X}`,            `  ${X}`],
			['//Z',               '//Z',                      t('kw_z_output')],
		];

		const table = details.createEl('table', { cls: 'hwm_keyword-table' });
		const thead = table.createEl('thead');
		const hrow  = thead.createEl('tr');
		[t('keywords_col_keyword'), t('keywords_col_syntax'), t('keywords_col_output')].forEach(h => hrow.createEl('th', { text: h }));
		const tbody = table.createEl('tbody');
		for (const [name, syntax, output] of KEYWORDS) {
			const row = tbody.createEl('tr');
			row.createEl('td', { text: name, cls: 'hwm_kw-name' });
			row.createEl('td').createEl('code', { text: syntax });
			// Mostra il testo dell'output su più righe se contiene \n
			const outTd = row.createEl('td');
			output.split('\n').forEach((ln, idx) => {
				if (idx > 0) outTd.createEl('br');
				outTd.createEl('code', { text: ln });
			});
		}
	}
}
