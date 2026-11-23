import { describe, expect, it } from 'vitest'
import { joinTypeText, splitTypeText, typeValueText, withTypeHead, withTypeParams } from './mysqlTypes'

describe('splitTypeText', () => {
  it('splits the parameters off the family', () => {
    expect(splitTypeText('varchar(255)')).toEqual({ head: 'varchar', params: '255' })
    expect(splitTypeText('decimal(10,2)')).toEqual({ head: 'decimal', params: '10,2' })
    expect(splitTypeText("enum('a','b')")).toEqual({ head: 'enum', params: "'a','b'" })
  })

  it('keeps a modifier after the parameters in the head', () => {
    expect(splitTypeText('int(10) unsigned')).toEqual({ head: 'int unsigned', params: '10' })
    expect(splitTypeText('varchar(30) character set latin1')).toEqual({
      head: 'varchar character set latin1',
      params: '30',
    })
  })

  it('leaves a type without parameters whole', () => {
    expect(splitTypeText('int unsigned')).toEqual({ head: 'int unsigned', params: null })
    expect(splitTypeText('')).toEqual({ head: '', params: null })
  })

  it('ignores parentheses inside quoted members', () => {
    expect(splitTypeText("enum('a(b)','c)')").params).toBe("'a(b)','c)'")
  })

  it('keeps unbalanced parameters in the Value part — malformed input stays editable', () => {
    expect(splitTypeText("enum('a','b")).toEqual({ head: 'enum', params: "'a','b" })
    expect(splitTypeText('decimal(10')).toEqual({ head: 'decimal', params: '10' })
  })
})

describe('joinTypeText', () => {
  it('places the parameters after the family word', () => {
    expect(joinTypeText('varchar', '255')).toBe('varchar(255)')
    expect(joinTypeText('int unsigned', '10')).toBe('int(10) unsigned')
  })

  it('leaves no parentheses for empty parameters', () => {
    expect(joinTypeText('varchar', '')).toBe('varchar')
    expect(joinTypeText('varchar', null)).toBe('varchar')
  })
})

describe('withTypeHead', () => {
  it('keeps the current parameters under a new family', () => {
    expect(withTypeHead('varchar(255)', 'char')).toBe('char(255)')
  })

  it('takes the parameters of a whole type typed into the Type cell', () => {
    expect(withTypeHead('int(11) unsigned', 'varchar(255)')).toBe('varchar(255)')
  })
})

describe('withTypeParams', () => {
  it('replaces the parameters and keeps the head', () => {
    expect(withTypeParams('varchar(255)', '100')).toBe('varchar(100)')
    expect(withTypeParams('int unsigned', '10')).toBe('int(10) unsigned')
    expect(withTypeParams('varchar(255)', '')).toBe('varchar')
  })

  it('folds bare, double-quoted, and backtick-quoted member text into one storage form', () => {
    expect(withTypeParams("enum('a','b')", 'a,b,c')).toBe("enum('a','b','c')")
    expect(withTypeParams("enum('a','b')", '"a"')).toBe("enum('a')")
    expect(withTypeParams("enum('a','b')", '`a`,`b`')).toBe("enum('a','b')")
    expect(withTypeParams("set('read','write')", "'x,y',z")).toBe("set('x,y','z')")
    expect(withTypeParams("enum('a','b')", 'it\'s')).toBe("enum('it''s')")
  })
})

describe('typeValueText', () => {
  it('paints plain member lists bare', () => {
    expect(typeValueText("enum('a','b','c')")).toBe('a,b,c')
    expect(typeValueText("set('read','write')")).toBe('read,write')
  })

  it('keeps the quoted form when a member cannot survive bare', () => {
    expect(typeValueText("enum('x,y','z')")).toBe("'x,y','z'")
    expect(typeValueText("enum('a(b)','c)')")).toBe("'a(b)','c)'")
    expect(typeValueText("enum('','one')")).toBe("'','one'")
    expect(typeValueText("enum('it''s')")).toBe("'it''s'")
  })

  it('passes non-member parameters through', () => {
    expect(typeValueText('varchar(255)')).toBe('255')
    expect(typeValueText('int unsigned')).toBe('')
  })
})
