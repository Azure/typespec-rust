/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CodegenError } from './errors.js';
import * as helpers from './helpers.js';
import { Use } from './use.js';
import * as rust from '../codemodel/index.js';

function findPageItemsField(model: rust.Model): rust.ModelField | undefined {
  for (const field of model.fields) {
    if (field.kind === 'additionalProperties' || (field.flags & rust.ModelFieldFlags.PageItems) === 0) {
      continue;
    }
    if (field.type.kind === 'model') {
      const nested = findPageItemsField(field.type);
      if (nested) {
        return nested;
      }
    }
    return field;
  }
  return undefined;
}

/**
 * Context contains contextual information about how types are used.
 * It's an implementation detail of CodeGenerator and isn't intended
 * for use outside of that class.
 */
export class Context {
  private readonly bodyFormatForModels = new Map<rust.Model, helpers.ModelFormat>();
  private readonly tryFromForRequestTypes = new Map<string, rust.ModelPayloadFormatType>();
  private readonly pagedResponseTypes = new Set<rust.Model>();
  private readonly pagedResponseUnions = new Set<rust.ResponseUnion>();
  private readonly lroStatusTypes = new Set<rust.Model>();
  private readonly lroResultTypes = new Map<rust.Model, rust.WireType>();

  /**
   * instantiates a new Context for the provided crate
   *
   * @param crate the crate for which the context will be constructed
   */
  constructor(crate: rust.Crate) {
    this.recursivePopulate(crate);
  }

  private recursivePopulate(module: rust.ModuleContainer): void {
    const recursiveAddBodyFormat = (type: rust.Type, format: helpers.ModelFormat) => {
      type = helpers.unwrapType(type);
      if (type.kind !== 'model') {
        return;
      }

      const existingFormat = this.bodyFormatForModels.get(type);
      if (existingFormat) {
        if (existingFormat === format) {
          // already processed this model
          return;
        }
        throw new CodegenError('UnsupportedTsp', `model ${type.name} cannot be used with both JSON and XML body formats`);
      }

      this.bodyFormatForModels.set(type, format);
      for (const field of type.fields) {
        recursiveAddBodyFormat(field.type, format);
      }
    };

    // enumerate all client methods, looking for enum and model
    // params/responses and their wire format (JSON/XML etc).
    for (const client of module.clients) {
      for (const method of client.methods) {
        if (method.kind === 'clientaccessor') {
          continue;
        } else if (method.kind === 'pageable' && method.returns.type.kind === 'pager') {
          // impls are for pagers only (not page iterators)
          if (method.returns.type.type.kind === 'responseUnion') {
            this.pagedResponseUnions.add(method.returns.type.type);
            for (const variant of method.returns.type.type.variants) {
              if (variant.response.kind === 'response' && variant.response.content.kind === 'model') {
                this.pagedResponseTypes.add(variant.response.content);
              }
            }
          } else {
            this.pagedResponseTypes.add(method.returns.type.type.content);
          }
        } else if (method.kind === 'lro' && method.returns.type.kind === 'poller') {
          this.lroStatusTypes.add(method.returns.type.type.content);

          if (method.returns.type.resultType !== undefined) {
            this.lroResultTypes.set(method.returns.type.type.content, method.returns.type.resultType.content);
          }
        }

        // TODO: this doesn't handle the case where a method sends/receives a HashMap<T>
        // or Vec<T> where T is an enum or model type.
        // https://github.com/Azure/typespec-rust/issues/65

        for (const param of method.params) {
          if (param.kind === 'body' || param.kind === 'partialBody') {
            if (param.type.format === 'NoFormat' || param.type.format === 'BinaryFormat') {
              // no body format to propagate
              continue;
            }
            if (param.type.content.kind === 'enum' || param.type.content.kind === 'model' || param.type.content.kind === 'discriminatedUnion') {
              this.tryFromForRequestTypes.set(helpers.getTypeDeclaration(param.type.content), param.type.format);
            }
            recursiveAddBodyFormat(param.type.content, helpers.convertResponseFormat(param.type.format));
          }
        }

        switch (method.returns.type.kind) {
          case 'pageIterator':
          case 'pager': {
            const responseType = method.returns.type.type;
            if (responseType.kind === 'responseUnion') {
              for (const variant of responseType.variants) {
                if (variant.response.kind === 'response' && variant.response.content.kind === 'model'
                  && (variant.response.format === 'JsonFormat' || variant.response.format === 'XmlFormat')) {
                  recursiveAddBodyFormat(variant.response.content, helpers.convertResponseFormat(variant.response.format));
                }
              }
            } else {
              recursiveAddBodyFormat(responseType.content, helpers.convertResponseFormat(responseType.format));
            }
            break;
          }
          case 'response': {
            if (method.returns.type.format !== 'NoFormat' && method.returns.type.format !== 'BinaryFormat') {
              recursiveAddBodyFormat(method.returns.type.content, helpers.convertResponseFormat(method.returns.type.format));
            }
            break;
          }
          case 'responseUnion': {
            for (const variant of method.returns.type.variants) {
              if (variant.response.kind === 'response' && (variant.response.format === 'JsonFormat' || variant.response.format === 'XmlFormat')) {
                recursiveAddBodyFormat(variant.response.content, helpers.convertResponseFormat(variant.response.format));
              }
            }
            break;
          }
        }
      }
    }

    for (const subModule of module.subModules) {
      this.recursivePopulate(subModule);
    }
  }

  /**
   * returns the impl TryFrom<T> for RequestContent<T> where T is type.
   * if no impl is required, the empty string is returned.
   *
   * @param model the model for which to implement TryFrom
   * @param use the use statement builder currently in scope
   * @returns the impl TryFrom<T> block for type or the empty string
   */
  getTryFromForRequestContent(model: rust.DiscriminatedUnion | rust.Enum | rust.Model, use: Use): string {
    const format = this.tryFromForRequestTypes.get(helpers.getTypeDeclaration(model));
    if (!format) {
      return '';
    }

    if (format != 'JsonFormat') {
      use.add('azure_core::http', format);
    }
    use.add('azure_core', 'Result');
    use.add('azure_core::http', 'RequestContent');
    const moduleName = helpers.convertResponseFormat(format);
    use.add('azure_core', `${moduleName}::to_${moduleName}`);

    const indent = new helpers.indentation();
    const formatTypeDeclaration = `${format !== 'JsonFormat' ? `, ${format}` : ''}`;
    let content = `impl TryFrom<${helpers.getTypeDeclaration(model)}> for RequestContent<${helpers.getTypeDeclaration(model)}${formatTypeDeclaration}> {\n`;
    content += `${indent.get()}type Error = azure_core::Error;\n`;
    content += `${indent.get()}fn try_from(value: ${helpers.getTypeDeclaration(model)}) -> Result<Self> {\n`;
    content += `${indent.push().get()}Ok(to_${moduleName}(&value)?.into())\n`;
    content += `${indent.pop().get()}}\n`;
    content += '}\n\n';
    return content;
  }

  /**
   * returns the impl azure_core::Error for the error type.
   * if no impl is required, the empty string is returned.
   *
   * @param model the model for which to implement TryFrom
   * @param use the use statement builder currently in scope
   * @returns the impl TryFrom<T> block for type or the empty string
   */
  getTryFromForError(model: rust.Model, use: Use): string {
    if ((model.flags & rust.ModelFlags.Error) === 0) {
      return '';
    }

    // eslint-disable-next-line no-useless-assignment
    let deserialize = '';
    const bodyFormat = this.getModelBodyFormat(model) as string;
    switch (bodyFormat) {
      case 'json':
        deserialize = 'Ok(raw_response.body().json()?)';
        break;
      case 'xml':
        deserialize = 'Ok(raw_response.body().xml()?)';
        break;
      default:
        throw new CodegenError('InternalError', `found unknown model body format '${bodyFormat}' for model ${model.name}.`);
    }

    use.add('azure_core::error', 'ErrorKind');
    const indent = new helpers.indentation();
    let content = `impl TryFrom<azure_core::Error> for ${helpers.getTypeDeclaration(model)} {\n`;
    content += `${indent.get()}type Error = azure_core::Error;\n`;
    content += `${indent.get()}fn try_from(error: azure_core::Error) -> std::result::Result<Self, Self::Error> {\n`;
    content += `${indent.push().get()}match error.kind() {`
    content += `${indent.push().get()}ErrorKind::HttpResponse { raw_response: Some(raw_response), .. } => ${deserialize},`;
    content += `${indent.get()}_ => Err(azure_core::Error::with_message(azure_core::error::ErrorKind::DataConversion, "ErrorKind was not HttpResponse and could not be parsed."))`;
    content += `${indent.pop().get()}}\n`;
    content += `${indent.pop().get()}}\n`;
    content += '}\n\n';
    return content;
  }

  /**
   * returns the body format for the provided model
   * 
   * @param model the model for which to determine the format
   * @returns the body format
   */
  getModelBodyFormat(model: rust.Model): helpers.ModelFormat {
    let bodyFormat = this.bodyFormatForModels.get(model);
    if (!bodyFormat) {
      // tsp behavior is to default to json when not specified.
      // we should only hit this for cases where a model isn't
      // used by an operation and has explicitly been annotated
      // to not be pruned.
      bodyFormat = 'json';
    }
    return bodyFormat;
  }

  /**
   * returns an azure_core::http::Page impl for the provided model
   * or undefined if the model isn't a paged response type.
   * 
   * @param model the model for which to create the Page impl
   * @param use the use statement builder currently in scope
   * @returns the Page impl or undefined
   */
  getPageImplForType(model: rust.Model, use: Use): string | undefined {
    if (!this.pagedResponseTypes.has(model)) {
      return undefined;
    }

    // find the page items field in the model.
    // since the items can be nested, we need to
    // traverse through the models.

    const fieldPaths = new Array<string>();
    const recursiveFindPageItemsField = function(model: rust.Model): rust.ModelField | undefined {
      for (const field of model.fields) {
        if (field.kind === 'additionalProperties') {
          continue;
        }
        if ((field.flags & rust.ModelFieldFlags.PageItems) !== 0) {
          fieldPaths.push(field.name);
          let pageItemsField: rust.ModelField | undefined;
          if (field.type.kind === 'model') {
            pageItemsField = recursiveFindPageItemsField(field.type);
          }

          // if the child type has a paged items field then favor that (nested case)
          if (pageItemsField) {
            return pageItemsField;
          } else {
            return field;
          }
        }
      }
      return undefined;
    };

    const pageItemsField = recursiveFindPageItemsField(model);
    if (!pageItemsField) {
      throw new CodegenError('InternalError', `didn't find page items field in model ${model.name}`);
    }

    use.addForType(model);
    use.addForType(pageItemsField.type);
    use.add('async_trait', 'async_trait');
    use.add('azure_core', 'Result');
    use.add('azure_core::http::pager', 'Page');

    const indent = new helpers.indentation();

    let content = '#[async_trait]\n';
    content += `impl Page for ${model.name} {\n`;
    content += `${indent.get()}type Item = ${helpers.getTypeDeclaration(helpers.unwrapType(pageItemsField.type))};\n`;
    content += `${indent.get()}type IntoIter = <${helpers.getTypeDeclaration(pageItemsField.type)} as IntoIterator>::IntoIter;\n`;
    content += `${indent.get()}async fn into_items(self) -> Result<Self::IntoIter> {\n`;
    content += `${indent.push().get()}Ok(self.${fieldPaths.join('.')}.into_iter())\n`;
    content += `${indent.pop().get()}}\n`; // end fn
    content += '}\n\n'; // end impl

    return content;
  }

  getPageImplForResponseUnion(responseUnion: rust.ResponseUnion, use: Use): string | undefined {
    if (!this.pagedResponseUnions.has(responseUnion)) {
      return undefined;
    }

    const bodyVariants = responseUnion.variants.filter(variant => variant.hasBody);
    if (bodyVariants.some(variant =>
      variant.response.kind !== 'response' || variant.response.content.kind !== 'model')) {
      throw new CodegenError('UnsupportedTsp', `pageable response union ${responseUnion.name} has an unsupported body response type`);
    }
    const itemFields = bodyVariants.map(variant => {
      if (variant.response.kind !== 'response' || variant.response.content.kind !== 'model') {
        throw new CodegenError('InternalError', `pageable response union ${responseUnion.name} has an invalid body variant`);
      }
      const field = findPageItemsField(variant.response.content);
      if (!field) {
        throw new CodegenError('InternalError', `didn't find page items field in model ${variant.response.content.name}`);
      }
      return { variant, field };
    });

    const firstItemField = itemFields[0]?.field;
    if (!firstItemField) {
      throw new CodegenError('InternalError', `pageable response union ${responseUnion.name} has no body variant`);
    }
    const itemType = helpers.unwrapType(firstItemField.type);
    const itemTypeName = helpers.getTypeDeclaration(itemType);
    if (itemFields.some(({ field }) => helpers.getTypeDeclaration(helpers.unwrapType(field.type)) !== itemTypeName)) {
      throw new CodegenError('UnsupportedTsp', `pageable response union ${responseUnion.name} has incompatible page item types`);
    }

    use.addForType(responseUnion);
    use.addForType(itemType);
    use.add('async_trait', 'async_trait');
    use.add('azure_core', 'Result');
    use.add('azure_core::http::pager', 'Page');

    const indent = new helpers.indentation();
    let content = '#[async_trait]\n';
    content += `impl Page for ${responseUnion.name} {\n`;
    content += `${indent.get()}type Item = ${itemTypeName};\n`;
    content += `${indent.get()}type IntoIter = Box<dyn Iterator<Item = Self::Item> + Send>;\n`;
    content += `${indent.get()}async fn into_items(self) -> Result<Self::IntoIter> {\n`;
    content += `${indent.push().get()}match self {\n`;
    for (const { variant } of itemFields) {
      content += `${indent.get()}Self::${variant.name}(response) => response.into_items().await.map(|items| Box::new(items) as Self::IntoIter),\n`;
    }
    for (const variant of responseUnion.variants.filter(variant => !variant.hasBody)) {
      content += `${indent.get()}Self::${variant.name}(_) => Ok(Box::new(std::iter::empty()) as Self::IntoIter),\n`;
    }
    content += `${indent.pop().get()}}\n`;
    content += `${indent.pop().get()}}\n`;
    content += '}\n\n';
    return content;
  }

  /**
   * returns an azure_core::http::poller::StatusMonitor impl for the provided model
   * or undefined if the model isn't an LRO type.
   *
   * @param model the model for which to create the Page impl
   * @param use the use statement builder currently in scope
   * @returns the StatusMonitor impl or undefined
   */
  getStatusMonitorImplForType(model: rust.Model, use: Use): string | undefined {
    if (!this.lroStatusTypes.has(model)) {
      return undefined;
    }

    const resultType = this.lroResultTypes.get(model);
    const formatType = resultType === undefined && helpers.getCrate(model.module).type === 'azure-arm' ? 'NoFormat'
      : this.getModelBodyFormat(model) === 'json' ? 'JsonFormat' : 'XmlFormat';
    use.add('azure_core::http', formatType);

    use.addForType(model);
    if (resultType !== undefined) {
      use.addForType(resultType);
    }
    use.add('azure_core::http::poller', 'StatusMonitor', 'PollerStatus');

    const indent = new helpers.indentation();

    const outputType = resultType !== undefined ? helpers.getTypeDeclaration(resultType) : '()';
    let content = `impl StatusMonitor for ${model.name} {\n`;
    content += `${indent.get()}type Output = ${outputType};\n`;
    content += `${indent.get()}type Format = ${formatType};\n`;
    content += `${indent.get()}fn status(&self) -> PollerStatus {\n`;

    const statusField = helpers.getStatusField(model);
    content += `${indent.push().get()}${helpers.getPollerStatusExpression('self', statusField)}\n`;

    content += `${indent.pop().get()}}\n`; // end fn
    content += '}\n\n'; // end impl

    return content;
  }
}
