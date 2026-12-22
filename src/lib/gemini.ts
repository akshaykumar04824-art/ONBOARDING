import { GoogleGenAI } from '@google/genai';

function getAiClient(): GoogleGenAI {
  const apiKey = process.env['GEMINI_API_KEY'];
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export interface DocumentAnalysisResult {
  summary: string;
  documentTypeDetected: string;
  holderName: string;
  idNumberMasked: string;
  address: string;
  issueOrExpiryDate: string;
  validityNotes: string;
  warnings: string[];
  keyFacts: Array<{ label: string; value: string }>;
}

export const SUPPORTED_DOC_MIME_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/plain',
  'text/csv',
]);

function buildFileContentBlock(
  buffer: Buffer,
  mimeType: string,
): { type: 'image'; mime_type: string; data: string } | { type: 'document'; mime_type: string; data: string } {
  const base64 = buffer.toString('base64');
  if (mimeType.startsWith('image/')) {
    return { type: 'image', mime_type: mimeType, data: base64 };
  }
  return { type: 'document', mime_type: mimeType, data: base64 };
}

export async function analyzeDocumentStructured(params: {
  buffer: Buffer;
  mimeType: string;
  filename: string;
  docTypeHint?: string;
}): Promise<DocumentAnalysisResult> {
  const ai = getAiClient();
  const block = buildFileContentBlock(params.buffer, params.mimeType);

  const prompt = [
    `Analyze the attached uploaded file "${params.filename}".`,
    params.docTypeHint ? `Expected category: ${params.docTypeHint}.` : '',
    'Summarize key points and extract structured verification data strictly from what is visibly present in the document.',
    'For privacy, NEVER return a full Aadhaar, PAN, Driving Licence, or bank account number — mask all leading characters and keep at most the last 4 characters.',
    'If a field is missing, unreadable, or not applicable, return an empty string.',
    'List any legibility issues, expired dates, mismatched details, or compliance flags in warnings.',
  ]
    .filter(Boolean)
    .join(' ');

  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    system_instruction:
      'You are a careful KYC and operations document reviewer for an Indian last-mile delivery rider onboarding platform. Extract only factual details present in the uploaded file and always mask sensitive ID numbers to the last 4 characters.',
    input: [block, { type: 'text', text: prompt }],
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: 'Concise 2-3 sentence summary of the file.' },
          documentTypeDetected: {
            type: 'string',
            description: 'Detected type such as Aadhaar Card, PAN Card, Driving Licence, Bike RC, Electricity Bill, Spreadsheet, Report, or Unknown.',
          },
          holderName: { type: 'string', description: 'Person or organization name on the document.' },
          idNumberMasked: {
            type: 'string',
            description: 'Masked ID/document number showing at most the last 4 characters.',
          },
          address: { type: 'string', description: 'Address shown on the document if present.' },
          issueOrExpiryDate: {
            type: 'string',
            description: 'Issue date, bill date, or validity/expiry date if visible.',
          },
          validityNotes: {
            type: 'string',
            description: 'Notes about readability, completeness, or KYC readiness.',
          },
          warnings: {
            type: 'array',
            items: { type: 'string' },
            description: 'Potential issues, blurriness, expiry, or missing fields.',
          },
          keyFacts: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                label: { type: 'string' },
                value: { type: 'string' },
              },
              required: ['label', 'value'],
            },
            description: 'Up to 10 key extracted label-value pairs.',
          },
        },
        required: [
          'summary',
          'documentTypeDetected',
          'holderName',
          'idNumberMasked',
          'address',
          'issueOrExpiryDate',
          'validityNotes',
          'warnings',
          'keyFacts',
        ],
      },
    },
  });

  const rawText = interaction.output_text?.trim();
  if (!rawText) {
    throw new Error('Document analysis returned an empty response.');
  }
  return JSON.parse(rawText) as DocumentAnalysisResult;
}

export async function askQuestionAboutDocument(params: {
  buffer: Buffer;
  mimeType: string;
  filename: string;
  question: string;
}): Promise<string> {
  const ai = getAiClient();
  const block = buildFileContentBlock(params.buffer, params.mimeType);

  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    system_instruction:
      'Answer the operations manager question strictly using the attached uploaded document. Format concisely in Markdown. Mask sensitive identity numbers (Aadhaar, PAN, Licence) to at most the last 4 characters. If the answer is not present in the document, state that clearly.',
    input: [
      block,
      {
        type: 'text',
        text: `File: ${params.filename}\nQuestion: ${params.question}`,
      },
    ],
    store: false,
  });

  return interaction.output_text?.trim() || 'No answer was returned for this document.';
}

export interface GroundedPlace {
  name: string;
  url: string;
  reviewSnippets: string[];
}

export async function queryMapsGrounding(params: {
  query: string;
  latitude?: number;
  longitude?: number;
}): Promise<{ answer: string; places: GroundedPlace[] }> {
  const ai = getAiClient();

  const mapsTool: {
    type: 'google_maps';
    latitude?: number;
    longitude?: number;
  } = { type: 'google_maps' };

  if (
    typeof params.latitude === 'number' &&
    Number.isFinite(params.latitude) &&
    typeof params.longitude === 'number' &&
    Number.isFinite(params.longitude)
  ) {
    mapsTool.latitude = params.latitude;
    mapsTool.longitude = params.longitude;
  }

  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    system_instruction:
      'You are an India last-mile delivery operations assistant. Use Google Maps data to provide accurate hubs, two-wheeler service centers, fuel stations, RTO offices, and courier depots across India. Respond concisely in Markdown.',
    input: params.query,
    tools: [mapsTool],
    store: false,
  });

  const placesByUrl = new Map<string, GroundedPlace>();

  const normalizeSnippets = (raw: unknown): string[] => {
    if (!Array.isArray(raw)) return [];
    return raw
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object' && 'text' in item) {
          const textVal = (item as { text?: unknown }).text;
          return typeof textVal === 'string' ? textVal : '';
        }
        return '';
      })
      .filter(Boolean)
      .slice(0, 3);
  };

  for (const step of interaction.steps ?? []) {
    if (step.type === 'google_maps_result') {
      const results = (step as { result?: unknown[] }).result ?? [];
      for (const res of results) {
        const places = (res as { places?: Array<{ name?: string; url?: string; review_snippets?: unknown }> }).places ?? [];
        for (const place of places) {
          if (place.url) {
            placesByUrl.set(place.url, {
              name: place.name || 'Google Maps Place',
              url: place.url,
              reviewSnippets: normalizeSnippets(place.review_snippets),
            });
          }
        }
      }
    } else if (step.type === 'model_output') {
      for (const block of step.content ?? []) {
        if (block.type === 'text') {
          for (const ann of block.annotations ?? []) {
            if (ann.type === 'place_citation' && ann.url && !placesByUrl.has(ann.url)) {
              placesByUrl.set(ann.url, {
                name: (ann as { name?: string }).name || 'Google Maps Place',
                url: ann.url,
                reviewSnippets: normalizeSnippets(
                  (ann as { review_snippets?: unknown }).review_snippets,
                ),
              });
            } else if (ann.type === 'url_citation' && ann.url && !placesByUrl.has(ann.url)) {
              placesByUrl.set(ann.url, {
                name: (ann as { title?: string }).title || ann.url,
                url: ann.url,
                reviewSnippets: [],
              });
            }
          }
        }
      }
    }
  }

  return {
    answer: interaction.output_text?.trim() || 'No grounded Maps response returned.',
    places: Array.from(placesByUrl.values()),
  };
}
