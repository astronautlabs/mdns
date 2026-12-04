export interface Address {
  address: string
  family: 'IPv4' | 'IPv6'
  internal?: boolean
}
