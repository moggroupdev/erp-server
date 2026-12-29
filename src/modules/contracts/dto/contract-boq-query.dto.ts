import { plainToInstance, Transform } from 'class-transformer';
import { ArrayMinSize, ArrayUnique, IsArray, IsInt, IsNotEmpty, IsPositive, ValidateNested } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { IsUuidString } from 'src/utils/decorators';

const QUANTITY_RE = /^\d+$/;

export class ContractBoqItemDto {
  @IsUuidString()
  @IsNotEmpty()
  contractItemId: string;

  @IsInt()
  @IsPositive()
  quantity: number;
}

/** Parses comma-separated (or repeated) `contractItemId:quantity` pairs. */
function parseBoqItems({ value }: { value: unknown }) {
  const entries: unknown[] = Array.isArray(value) ? value : [value];
  if (!entries.every((entry) => typeof entry === 'string')) return value;

  return entries
    .flatMap((entry) => entry.split(','))
    .map((pair) => {
      const [contractItemId, quantity, ...rest] = pair.split(':');
      return plainToInstance(ContractBoqItemDto, {
        contractItemId: contractItemId.toLowerCase(),
        quantity:
          rest.length === 0 && quantity && QUANTITY_RE.test(quantity) && Number.isSafeInteger(Number(quantity))
            ? Number(quantity)
            : NaN,
      });
    });
}

export class ContractBoqQueryDto {
  @Transform(parseBoqItems)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique((item: ContractBoqItemDto) => item?.contractItemId)
  @ValidateNested({ each: true })
  @ApiProperty({
    type: String,
    description: 'Comma-separated `contractItemId:quantity` pairs for the product lines to include.',
  })
  items: ContractBoqItemDto[];
}
