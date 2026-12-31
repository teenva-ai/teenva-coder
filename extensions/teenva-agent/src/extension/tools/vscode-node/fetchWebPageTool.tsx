/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { BasePromptElementProps, Chunk, PromptElement, PromptSizing, TextChunk, useKeepWith } from '@vscode/prompt-tsx';
import { CancellationToken, LanguageModelDataPart, LanguageModelPromptTsxPart, LanguageModelTextPart, LanguageModelToolInvocationOptions, LanguageModelToolInvocationPrepareOptions, LanguageModelToolResult, lm, PreparedToolInvocation, ProviderResult } from 'vscode';
import { ILogService } from '../../../platform/log/common/logService';
import { URI } from '../../../util/vs/base/common/uri';
import { IInstantiationService } from '../../../util/vs/platform/instantiation/common/instantiation';
import { isImageDataPart } from '../../conversation/common/languageModelChatMessageHelpers';
import { renderPromptElementJSON } from '../../prompts/node/base/promptRenderer';
import { imageDataPartToTSX } from '../../prompts/node/panel/toolCalling';
import { ToolName } from '../common/toolNames';
import { ICopilotTool, ToolRegistry } from '../common/toolsRegistry';
import { encodeUrlHostname } from '../common/toolUtils';

interface IFetchWebPageParams {
	urls: string[];
	query?: string;
}

/**
 * The internal tool that we wrap.
 */
const internalToolName = 'vscode_fetchWebPage_internal';

interface WebPageRawResult {
	uri: URI;
	content: string;
}

interface WebPageImageResult {
	uri: URI;
	imagePart: LanguageModelDataPart;
}

/**
 * A thin wrapper tool to provide prompt-tsx priority on top of the internal tool.
 */
class FetchWebPageTool implements ICopilotTool<IFetchWebPageParams> {

	constructor(
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ILogService private readonly _logService: ILogService
	) { }

	public static readonly toolName = ToolName.FetchWebPage;
	public static readonly nonDeferred = true;

	prepareInvocation(_options: LanguageModelToolInvocationPrepareOptions<IFetchWebPageParams>, _token: CancellationToken): ProviderResult<PreparedToolInvocation> {
		// The Core version of this tool handles the confirmation message & other messages
		this._logService.trace('FetchWebPageTool: prepareInvocation');
		return {
			presentation: 'hidden'
		};
	}

	async invoke(options: LanguageModelToolInvocationOptions<IFetchWebPageParams>, token: CancellationToken): Promise<LanguageModelToolResult> {
		this._logService.trace('FetchWebPageTool: invoke');
		const tool = lm.tools.find(t => t.name === internalToolName);
		if (!tool) {
			throw new Error('Tool not found');
		}
		// Encode URLs for security before processing
		const encodedUrls = options.input.urls.map(url => encodeUrlHostname(url).encoded);
		const { content } = await lm.invokeTool(internalToolName, { ...options, input: { ...options.input, urls: encodedUrls } }, token);
		if (encodedUrls.length !== content.length) {
			this._logService.error(`Expected ${encodedUrls.length} responses but got ${content.length}`);
			return new LanguageModelToolResult([
				new LanguageModelTextPart('Error: I did not receive the expected number of responses from the tool.')
			]);
		}

		const invalidUrls: string[] = [];
		const unrankedWebPages: WebPageRawResult[] = [];
		const imageResults: WebPageImageResult[] = [];

		for (let i = 0; i < encodedUrls.length; i++) {
			try {
				const uri = URI.parse(encodedUrls[i]);
				const contentPart = content[i];

				if (options.model?.capabilities.supportsImageToText && isImageDataPart(contentPart)) {
					// Handle image data - just pass it through
					imageResults.push({ uri, imagePart: contentPart });
				} else if (contentPart instanceof LanguageModelTextPart) {
					// Handle text content
					unrankedWebPages.push({ uri, content: contentPart.value });
				} else {
					// Handle other data parts as text if they have a value property
					const textValue = (contentPart as any).value;
					if (typeof textValue === 'string') {
						unrankedWebPages.push({ uri, content: textValue });
					} else {
						this._logService.warn(`Unsupported content type at index ${i}: ${encodedUrls[i]}`);
						invalidUrls.push(encodedUrls[i]);
					}
				}
			} catch (error) {
				this._logService.error(`Invalid URL at index ${i}: ${encodedUrls[i]}`, error);
				invalidUrls.push(encodedUrls[i]);
			}
		}

		const element = await renderPromptElementJSON(
			this._instantiationService,
			WebPageResults,
			{ unrankedWebPages, imageResults, invalidUrls },
			options.tokenizationOptions,
			token
		);

		return new LanguageModelToolResult([new LanguageModelPromptTsxPart(element)]);
	}
}

ToolRegistry.registerTool(FetchWebPageTool);

interface WebPageResultsProps extends BasePromptElementProps {
	unrankedWebPages: WebPageRawResult[];
	imageResults: WebPageImageResult[];
	invalidUrls: string[];
}

class WebPageResults extends PromptElement<WebPageResultsProps, void> {
	render(_state: void, _sizing: PromptSizing) {
		return <>
			{
				this.props.unrankedWebPages.map(result => <WebPageRawContent uri={result.uri} content={result.content} passPriority />)
			}
			{
				this.props.imageResults.map(result => <WebPageImage uri={result.uri} imagePart={result.imagePart} passPriority />)
			}
			{
				this.props.invalidUrls.map(url => <TextChunk>Invalid URL so no data was provided: {url}</TextChunk>)
			}
		</>;
	}
}

interface WebPageImageProps extends BasePromptElementProps {
	uri: URI;
	imagePart: LanguageModelDataPart;
}

class WebPageImage extends PromptElement<WebPageImageProps, void> {
	render(_state: void, _sizing: PromptSizing) {
		const KeepWith = useKeepWith();
		const imageElement = imageDataPartToTSX(this.props.imagePart);

		return <Chunk passPriority>
			<KeepWith>
				<TextChunk>Here is an image from the web page {this.props.uri.toString()}:</TextChunk>
			</KeepWith>
			<KeepWith passPriority>
				{imageElement}
			</KeepWith>
		</Chunk>;
	}
}

interface WebPageRawContentProps extends BasePromptElementProps {
	uri: URI;
	content: string;
}

class WebPageRawContent extends PromptElement<WebPageRawContentProps, void> {
	render(_state: void, _sizing: PromptSizing) {
		const KeepWith = useKeepWith();
		return <Chunk passPriority>
			<KeepWith>
				<TextChunk>Here is the content of the web page {this.props.uri.toString()}:</TextChunk>
			</KeepWith>
			<KeepWith passPriority>
				<TextChunk>{this.props.content}</TextChunk>
			</KeepWith>
		</Chunk>;
	}
}
